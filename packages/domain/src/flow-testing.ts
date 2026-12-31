import { computeMeter, saveComputeUsage } from "./compute-usage.ts";
import { limitRequests } from "./request-limits.ts";
import type { Pool } from "pg";
import { AppError } from "../../contracts/src/errors.ts";
import { CompilationError } from "../../contracts/src/compilation.ts";
import { flowDefinition, flowProblems, nodeSecrets, upgradeFlow, type FlowDefinition, type FlowStage } from "../../contracts/src/flow.ts";
import type { FlowTestInput, FlowTestResult, FlowTestStep } from "../../contracts/src/flow-test.ts";
import type { ExecuteOptions, ExecutionResult } from "../../../apps/executor/src/supervisor.ts";
import type { compile } from "../../../apps/executor/src/compiler.ts";
import { attributeLine, compileFlow, flowFromScripts, type StageCompilation } from "../../script-sdk/src/flow/compiler.ts";
import type { Actor } from "./authorization.ts";
import { decryptPrivate } from "./private-crypto.ts";
import { secretsByName } from "./flow-connections.ts";
import { requirePermission } from "./membership.ts";
import { endpointFor } from "./endpoints.ts";
import { secretForUse } from "./secrets.ts";
import { pinSourceImports, resolveSharedModules } from "./shared-code.ts";
import { generatedLine } from "./source-map.ts";

/** Testing a route needs read access to its code and the test permission; effects such as real messages need more. */
export async function requireTestAuthority(pool: Pool, actor: Actor, endpointId: string, effects: boolean) {
	const { endpoint } = await endpointFor(pool, actor, endpointId, "code.read");
	const scope = { type: "project" as const, id: endpoint.project_id };
	await requirePermission(pool, actor, scope, "code.test");
	if (effects) await requirePermission(pool, actor, scope, "code.test.effects");

	return endpoint;
}

type Engine = {
	compile: (input: unknown) => ReturnType<typeof compile>;
	run: (options: ExecuteOptions & { dryRun: true }) => Promise<ExecutionResult>;
};

type TestRequest = {
	body: Uint8Array;
	headers: Record<string, string>;
	contentType: string;
	method: string;
	receivedAt: string;
	unsigned: boolean;
};

async function testRequest(pool: Pool, actor: Actor, endpoint: { id: string; project_id: string }, input: FlowTestInput): Promise<TestRequest> {
	if (input.example) {
		const headers = Object.fromEntries(Object.entries(input.example.headers).map(([name, value]) => [name.toLowerCase(), value]));

		return {
			body: new TextEncoder().encode(input.example.body),
			headers: { ...headers, "content-type": input.example.contentType },
			contentType: input.example.contentType,
			method: input.example.method,
			receivedAt: new Date().toISOString(),
			unsigned: true,
		};
	}

	await requirePermission(pool, actor, { type: "project", id: endpoint.project_id }, "payload.read");
	const row = (await pool.query("SELECT original_body,headers,content_type,request_method,received_at FROM payloadbay.event WHERE id=$1 AND endpoint_id=$2", [input.eventId, endpoint.id])).rows[0];
	if (!row) throw new AppError("not_found", 404, "This request isn't stored any more. Choose another one");

	return {
		body: new Uint8Array(row.original_body),
		headers: row.headers,
		contentType: row.headers["content-type"] ?? row.content_type,
		method: row.request_method ?? "POST",
		receivedAt: new Date(row.received_at).toISOString(),
		unsigned: false,
	};
}

async function testFlow(pool: Pool, endpointId: string, input: FlowTestInput): Promise<FlowDefinition> {
	if (input.definition) return upgradeFlow(input.definition);
	const row = (await pool.query("SELECT p.flow_definition,CASE WHEN i.sdk_version='native' THEN '' ELSE i.body END AS ingress,CASE WHEN s.sdk_version='native' THEN '' ELSE s.body END AS processing FROM payloadbay.publication p JOIN payloadbay.stage_revision i ON i.id=p.ingress_revision_id JOIN payloadbay.stage_revision s ON s.id=p.processing_revision_id WHERE p.id=$1 AND p.endpoint_id=$2", [input.publicationId, endpointId])).rows[0];
	if (!row) throw new AppError("not_found", 404, "Publication unavailable");
	const parsed = flowDefinition.safeParse(row.flow_definition);

	// A version published from scripts alone runs as the flow they convert to.
	return upgradeFlow(parsed.success ? parsed.data : flowFromScripts({ ingress: row.ingress, processing: row.processing }));
}

const text = (value: unknown) => (typeof value === "string" ? value : value instanceof Uint8Array ? new TextDecoder().decode(value) : "");

/** The steps a stage logged, with a Code node's own log lines attached to it. */
function readSteps(logs: unknown[], stage: StageCompilation, bundle: { sourceMap: Record<string, unknown> }): FlowTestStep[] {
	const steps: FlowTestStep[] = [];
	let pending: NonNullable<FlowTestStep["logs"]> = [];
	for (const log of logs as { level: string; message: string; data?: Record<string, unknown> }[]) {
		if (log.message !== "flow.step" || typeof log.data?.step !== "string") {
			pending.push({ level: log.level, message: log.message, ...(log.data === undefined ? {} : { data: log.data }) });
			continue;
		}

		const { step, outcome, data, large, message, stack } = log.data as {
			step: string;
			outcome: string;
			data?: Record<string, unknown>;
			large?: true;
			message?: string;
			stack?: string;
		};
		const region = stage.regions.find((candidate) => candidate.nodeId === step);
		const at = stack && region ? generatedLine(stack, bundle.sourceMap, stage.body) : undefined;
		const place = at === undefined ? undefined : attributeLine(stage.regions, at);
		steps.push({
			nodeId: step,
			outcome,
			...(data ? { data } : {}),
			...(large ? { large } : {}),
			...(message ? { message } : {}),
			...(place?.nodeId === step ? { line: place.line } : {}),
			...(pending.length ? { logs: pending } : {}),
		});
		pending = [];
	}

	return steps;
}

/** A type or syntax error in a Code node, as that node's failed step; undefined when the error isn't in a node's own code. */
function compileStep(error: unknown, stage: StageCompilation): FlowTestStep | undefined {
	if (!(error instanceof CompilationError)) return undefined;
	for (const diagnostic of error.diagnostics) {
		const place = attributeLine(stage.regions, diagnostic.line);
		if (place)
			return {
				nodeId: place.nodeId,
				outcome: "error",
				message: diagnostic.message,
				line: place.line,
			};
	}

	return undefined;
}

/**
 * Runs a flow on one request and reports the path it took, what every node added, what the sender gets and what would be
 * delivered. Nothing is stored or sent, and code can't reach the network. The flow may be unfinished: the run then ends at
 * the node that still needs a setting.
 *
 * Signatures are checked with the project's real secrets. Code could hand a secret back to the caller, so a flow whose
 * code runs with secrets needs the right to publish, which gives the same access.
 */
export async function testFlowRun(pool: Pool, actor: Actor, endpointId: string, input: FlowTestInput, encryptionKey: string, engine: Engine): Promise<FlowTestResult> {
	const meter = computeMeter(engine.run);
	try {
		return await runFlowTest(pool, actor, endpointId, input, encryptionKey, { ...engine, run: meter.run });
	} finally {
		await saveComputeUsage(pool, { source: "test", endpointId }, meter.total());
	}
}

async function runFlowTest(pool: Pool, actor: Actor, endpointId: string, input: FlowTestInput, encryptionKey: string, engine: Engine): Promise<FlowTestResult> {
	const endpoint = await requireTestAuthority(pool, actor, endpointId, false);
	const scope = { type: "project" as const, id: endpoint.project_id as string };
	await limitRequests(pool, { ["flow-test:user:" + actor.userId]: 30, ["flow-test:project:" + scope.id]: 60 }, "Wait a minute before running more tests");
	const flow = await testFlow(pool, endpoint.id, input);
	const broken = flowProblems(flow).filter((problem) => !problem.setup);
	if (broken.length) throw new AppError("flow_invalid", 422, broken[0].message, { problems: broken });
	const request = await testRequest(pool, actor, { id: endpoint.id, project_id: scope.id }, input);

	const names = [...new Set(flow.nodes.flatMap(nodeSecrets))];
	if (names.length && flow.nodes.some((node) => node.type === "code" || node.type === "script")) await requirePermission(pool, actor, scope, "code.publish");
	const secrets: Record<string, string> = {};
	for (const [name, id] of await secretsByName(pool, scope.id, names)) secrets[name] = decryptPrivate<{ value: string }>((await secretForUse(pool, actor, id)).encrypted_value, encryptionKey).value;

	const compiled = compileFlow(flow, { trace: { unsigned: request.unsigned } });
	const drafts = (await pool.query("SELECT stage,shared_bindings FROM payloadbay.draft WHERE endpoint_id=$1", [endpoint.id])).rows as { stage: FlowStage; shared_bindings: Record<string, string> }[];
	const result: FlowTestResult = {
		steps: [],
		answer: null,
		delivery: null,
		durationMs: 0,
	};

	async function run(stage: FlowStage, context: Record<string, unknown>) {
		const source = compiled[stage];
		const bindings = source.sharedBindings.length ? await pinSourceImports(pool, actor, scope, source.body, drafts.find((draft) => draft.stage === stage)?.shared_bindings ?? {}) : {};
		const sharedModules = await resolveSharedModules(pool, actor, scope, bindings);
		let bundle: Awaited<ReturnType<typeof compile>>;
		try {
			bundle = await engine.compile({
				stage,
				body: source.body,
				sourceId: stage,
				sharedModules,
			});
		} catch (error) {
			const step = compileStep(error, source);
			if (!step) throw error;
			result.steps.push(step);

			return undefined;
		}

		const { deadlineMs } = stage === "ingress" ? { deadlineMs: 2000 } : { deadlineMs: 10000 };
		const outcome = await engine.run({
			stage,
			bundle: bundle.bundle,
			input: { ...context, secrets },
			maxFetches: 0,
			dryRun: true,
			deadlineMs,
		});
		result.steps.push(...readSteps(outcome.logs, source, bundle));
		result.durationMs += outcome.durationMs;

		return outcome.decision as {
			kind: string;
			response?: { status: number; headers?: Record<string, string>; body?: unknown };
			event?: { body: unknown; contentType: string; metadata?: Record<string, unknown> };
			targets?: string[];
			connection?: string;
		};
	}

	const stopped = () => ["setup", "error"].includes(result.steps.at(-1)?.outcome ?? "error");

	const answered = await run("ingress", {
		request: {
			body: request.body,
			headers: request.headers,
			contentType: request.contentType,
			method: request.method,
			url: "https://test.invalid/ingress",
		},
		endpointId: endpoint.id,
		receivedAt: request.receivedAt,
	});
	if (!answered || stopped()) return result;
	if (answered.response) result.answer = { status: answered.response.status, contentType: Object.entries(answered.response.headers ?? {}).find(([name]) => name.toLowerCase() === "content-type")?.[1] ?? "text/plain", body: text(answered.response.body) };
	if (answered.kind !== "accept" || !answered.event) return result;

	const id = crypto.randomUUID();
	const { event } = answered;
	const body = typeof event.body === "string" ? new TextEncoder().encode(event.body) : (event.body as Uint8Array);
	const processed = await run("processing", {
		event: {
			id,
			body,
			originalBody: request.body,
			headers: request.headers,
			contentType: event.contentType,
			metadata: event.metadata ?? {},
		},
		executionId: id,
		generation: 0,
		attempt: 0,
	});
	if (!processed || stopped() || processed.kind !== "complete") return result;
	result.delivery = {
		body: text(processed.event?.body ?? body),
		contentType: processed.event?.contentType ?? event.contentType,
		connection: processed.connection ?? null,
		targets: processed.targets ?? null,
	};

	return result;
}
