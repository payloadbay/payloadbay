import { reserveIngressDiagnostic } from "./ingress-diagnostics.ts";
import { checkIngressPolicy, type ProtectionBlock } from "./ingress-policy.ts";
import { assertExecutionDependencies } from "./execution-dependencies.ts";
import { validateProviderResponse } from "../../contracts/src/provider-response.ts";
import { executePipeline } from "./pipeline.ts";
import { admissionRefusal, admissionUsedUp, type AdmissionRefusal } from "./organization-policy.ts";
import { recordEndpointUsage } from "./usage.ts";
import { computeMeter, recordComputeUsage } from "./compute-usage.ts";
import { appendChange } from "./changes.ts";
import type { Pool } from "pg";
import { createHash } from "node:crypto";
import { transaction } from "./db.ts";
import { createExecutions, decideRouting, scriptDecision } from "./routing.ts";
import { resolvePinnedSecrets } from "./secrets.ts";
import { decideWithOverlap, swapPins } from "./secret-rotation.ts";
import { ingressDecision } from "../../contracts/src/lifecycle.ts";
import { AppError } from "../../contracts/src/errors.ts";
import type { ExecuteOptions, ExecutionResult } from "../../../apps/executor/src/supervisor.ts";

export type IngressInput = {
	key: string;
	body: Uint8Array;
	headers: Record<string, string>;
	method: string;
	url: string;
};

export type IngressOptions = {
	encryptionKey: string;
	bodyLimit?: number;
	headerLimit?: number;
	deadlineMs?: number;
	maxAttempts?: number;
	run: (options: ExecuteOptions) => Promise<ExecutionResult>;
};

const refusedAdmission: ReturnType<typeof ingressDecision.parse> = { kind: "reject", response: { status: 429, body: "Event acceptance is temporarily unavailable for this organization", headers: { "content-type": "text/plain" } } };

export async function receiveIngress(pool: Pool, input: IngressInput, options: IngressOptions) {
	if (input.body.byteLength > (options.bodyLimit ?? 1048576)) throw new AppError("body_too_large", 413, "Request body exceeds the configured limit");
	const headerBytes = Object.entries(input.headers).reduce((sum, [name, value]) => sum + Buffer.byteLength(name) + Buffer.byteLength(value) + 4, 0);
	if (headerBytes > (options.headerLimit ?? 16384)) throw new AppError("headers_too_large", 431, "Request headers exceed the configured limit");
	const headers: Record<string, string> = Object.fromEntries(Object.entries(input.headers).map(([key, value]) => [key.toLowerCase(), value]));
	if (headers.cookie) {
		const retained = headers.cookie
			.split(";")
			.map((part) => part.trim())
			.filter((part) => !/^(__Secure-|__Host-)?better-auth\./.test(part.split("=", 1)[0]));
		if (retained.length) headers.cookie = retained.join("; ");
		else delete headers.cookie;
	}

	if (/^Bearer pb_[A-Za-z0-9_-]{43}$/i.test(headers.authorization ?? "")) delete headers.authorization;
	const route = (
		await pool.query(
			`SELECT e.id,e.slug,e.project_id,e.priority,e.forward_group_id,w.organization_id,p.id AS publication_id,p.shared_versions,p.effective_bindings,r.bundle,r.sdk_version AS ingress_sdk FROM payloadbay.endpoint e JOIN payloadbay.project pr ON pr.id=e.project_id JOIN payloadbay.workspace w ON w.id=pr.workspace_id JOIN payloadbay.organization o ON o.id=w.organization_id AND o.installation_id=w.installation_id JOIN payloadbay.publication p ON p.id=e.active_publication_id JOIN payloadbay.stage_revision r ON r.id=p.ingress_revision_id WHERE e.ingress_key=$1 AND pr.archived_at IS NULL AND w.archived_at IS NULL AND o.archived_at IS NULL`,
			[input.key],
		)
	).rows[0];
	if (!route) throw new AppError("ingress_unavailable", 404, "Ingress route unavailable");
	let decision: ReturnType<typeof ingressDecision.parse>;
	let protectionReason: ProtectionBlock["reason"] | undefined;
	let refusal: AdmissionRefusal | null = null;
	const meter = computeMeter(options.run);
	try {
		const protection = await checkIngressPolicy(
			pool,
			route.id,
			{
				headers,
				method: input.method,
				path: new URL(input.url).pathname,
				bodySize: input.body.byteLength,
			},
			options.encryptionKey,
		);
		if (protection) {
			protectionReason = protection.reason;
			decision = { kind: "reject", response: { status: protection.status, body: protection.status === 429 ? "Too many requests" : "Blocked by request protection", headers: { "content-type": "text/plain", ...(protection.retryAfter ? { "retry-after": String(protection.retryAfter) } : {}) } } };
		} else if (route.forward_group_id && route.ingress_sdk === "native") {
			// A target group route without an ingress script stores the request untouched and acknowledges it.
			decision = ingressDecision.parse({
				kind: "accept",
				event: { body: input.body, contentType: headers["content-type"] ?? "application/octet-stream" },
				response: { status: 200, body: "ok", headers: { "content-type": "text/plain" } },
			});
		} else if ((refusal = await admissionUsedUp(pool, route.organization_id))) {
			decision = refusedAdmission;
		} else {
			await assertExecutionDependencies(pool, route.project_id, "ingress", route.shared_versions.ingress ?? {}, route.effective_bindings ?? []);
			const receivedAt = new Date().toISOString();

			const decide = async (swap: ReadonlyMap<string, string>, deadlineMs: number) => {
				const resolveSecrets = (refs: Record<string, string>) => resolvePinnedSecrets(pool, route.project_id, swapPins(refs, swap), options.encryptionKey);

				const execution = await executePipeline({
					bindings: route.effective_bindings ?? [],
					run: meter.run,
					resolveSecrets,
					stage: "ingress",
					group: route.organization_id,
					bundle: route.bundle,
					deadlineMs,
					input: {
						endpointId: route.id,
						receivedAt,
						secrets: await resolveSecrets(route.shared_versions.ingress?.secrets ?? {}),
						request: {
							body: input.body,
							headers,
							contentType: headers["content-type"] ?? "application/octet-stream",
							method: input.method,
							url: input.url,
						},
					},
				});
				const parsed = ingressDecision.safeParse(execution.decision);
				if (!parsed.success) throw new AppError("invalid_ingress_outcome", 502, "Ingress handler returned an invalid outcome");
				const outcome = parsed.data;
				if (outcome.kind === "accept" && outcome.targets && !route.forward_group_id) throw new AppError("invalid_ingress_outcome", 502, "setTarget needs a route that delivers to a target group");
				if (outcome.kind === "accept" && Buffer.from(outcome.event.body).byteLength > (options.bodyLimit ?? 1048576)) throw new AppError("body_too_large", 413, "Accepted event exceeds the configured limit");
				try {
					validateProviderResponse(outcome.response, { bodyBytes: options.bodyLimit ?? 1048576, headerBytes: options.headerLimit ?? 16384 });
				} catch {
					throw new AppError("invalid_ingress_outcome", 502, "Ingress handler returned an invalid HTTP response");
				}

				return outcome;
			};

			decision = await decideWithOverlap(
				pool,
				{
					endpointId: route.id,
					deadlineMs: options.deadlineMs ?? 2000,
					shared_versions: route.shared_versions,
					effective_bindings: route.effective_bindings,
				},
				decide,
			);
		}
	} catch (cause) {
		await transaction(pool, async (db) => {
			if (!(await reserveIngressDiagnostic(db, route.organization_id, input.body.byteLength, headers, {}))) return recordComputeUsage(db, { source: "ingress", endpointId: route.id }, meter.total());
			const recorded = (await db.query("INSERT INTO payloadbay.event(endpoint_id,publication_id,original_body,headers,content_type,accepted_body,ingress_outcome,request_method,response_status) VALUES($1,$2,$3,$4,$5,$6,'error',$7,$8) RETURNING id", [route.id, route.publication_id, Buffer.from(input.body), JSON.stringify(headers), headers["content-type"] ?? "application/octet-stream", Buffer.alloc(0), input.method, cause instanceof AppError ? cause.status : 500])).rows[0];
			await recordEndpointUsage(db, route.id, "ingress.recorded", recorded.id);
			await appendChange(db, { scope: { type: "project", id: route.project_id }, kind: "event.recorded", resourceId: recorded.id });
			await recordComputeUsage(db, { source: "ingress", endpointId: route.id, eventId: recorded.id }, meter.total());
		});
		throw cause;
	}

	const accepted = decision.kind === "accept" ? Buffer.from(decision.event.body) : Buffer.alloc(0);
	await transaction(pool, async (db) => {
		if (decision.kind === "accept") refusal = await admissionRefusal(db, route.organization_id, input.body.byteLength + accepted.byteLength);
		if (refusal) decision = refusedAdmission;

		const metadata = decision.kind === "accept" ? (decision.event.metadata ?? {}) : refusal ? { platform: { reason: refusal } } : protectionReason ? { platform: { protection: protectionReason } } : {};
		if (decision.kind !== "accept" && !(await reserveIngressDiagnostic(db, route.organization_id, input.body.byteLength, headers, metadata))) return recordComputeUsage(db, { source: "ingress", endpointId: route.id }, meter.total());
		// A forwarding route decides once, here, where the event goes; the decision is stored with the event.
		// The script may name the targets itself; otherwise the group's rules decide, always on the request as received.
		const routing = decision.kind === "accept" && route.forward_group_id ? (decision.targets ? await scriptDecision(db, route.forward_group_id, decision.targets) : await decideRouting(db, route.forward_group_id, { headers, route: route.slug, body: Buffer.from(input.body) })) : undefined;
		const event = (
			await db.query("INSERT INTO payloadbay.event(endpoint_id,publication_id,original_body,headers,content_type,accepted_body,metadata,ingress_outcome,request_method,response_status,routing_decision) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id", [
				route.id,
				route.publication_id,
				Buffer.from(input.body),
				JSON.stringify(headers),
				decision.kind === "accept" ? decision.event.contentType : (headers["content-type"] ?? "application/octet-stream"),
				decision.kind === "accept" ? accepted : Buffer.alloc(0),
				JSON.stringify(metadata),
				decision.kind,
				input.method,
				decision.response.status,
				routing ? JSON.stringify(routing) : null,
			])
		).rows[0];
		await recordEndpointUsage(db, route.id, "ingress.recorded", event.id);
		if (decision.kind !== "accept") {
			await appendChange(db, { scope: { type: "project", id: route.project_id }, kind: "event.recorded", resourceId: event.id });

			return recordComputeUsage(db, { source: "ingress", endpointId: route.id, eventId: event.id }, meter.total());
		}

		const responseBody = typeof decision.response.body === "string" ? Buffer.from(decision.response.body) : Buffer.from(decision.response.body);
		const digest = createHash("sha256")
			.update(JSON.stringify({ status: decision.response.status, headers: decision.response.headers ?? {} }))
			.update(responseBody)
			.digest("hex");
		await db.query("INSERT INTO payloadbay.receipt(event_id,ack_response_digest) VALUES($1,$2)", [event.id, digest]);
		await recordEndpointUsage(db, route.id, "ingress.accepted", event.id);
		await createExecutions(db, {
			eventId: event.id,
			endpointId: route.id,
			publicationId: route.publication_id,
			maxAttempts: options.maxAttempts ?? 5,
			priority: route.priority,
			decision: routing ?? null,
		});
		await appendChange(db, { scope: { type: "project", id: route.project_id }, kind: "event.accepted", resourceId: event.id });
		await recordComputeUsage(db, { source: "ingress", endpointId: route.id, eventId: event.id }, meter.total());
	});

	return decision.response;
}
