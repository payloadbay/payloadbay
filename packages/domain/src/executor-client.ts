import { executorIsolation, type ServerConfig } from "./config.ts";
import { AppError } from "../../contracts/src/errors.ts";
import { CompilationError } from "../../contracts/src/compilation.ts";
import { compiledStageSchema, diagnosticSchema } from "../../contracts/src/executor.ts";
import { z } from "zod";

type ExecutorTarget = Pick<ServerConfig, "executorUrl" | "executorToken"> & { executorEnabled?: boolean; deploymentMode?: ServerConfig["deploymentMode"]; executorMode?: ServerConfig["executorMode"] };

/** Whether this installation can compile and run scripts at all, so the dashboard can say so before anyone writes one. */
export function scriptsAvailable(config: Pick<ExecutorTarget, "executorEnabled" | "deploymentMode" | "executorMode">): "enabled" | "disabled" {
	if (config.executorEnabled === false) return "disabled";
	if (config.executorMode && executorIsolation(config) === "degraded") return "disabled";

	return "enabled";
}

/** Hosted instances never hand customer scripts to an executor that is not configured with a hardened runtime. */
function requireExecutor(config: ExecutorTarget) {
	if (config.executorEnabled === false) throw new AppError("executor_disabled", 503, "This installation runs without the script executor");
	if (config.executorMode && executorIsolation(config) === "degraded") throw new AppError("executor_isolation_required", 503, "Script execution is disabled until a hardened executor runtime is configured");
}

export async function compileSource(config: ExecutorTarget, input: unknown, signal?: AbortSignal) {
	requireExecutor(config);
	const response = await fetch(new URL("/compile", config.executorUrl), {
		method: "POST",
		headers: { authorization: "Bearer " + config.executorToken, "content-type": "application/json" },
		body: JSON.stringify(input),
		signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(7000)]) : AbortSignal.timeout(7000),
	}).catch(() => {
		throw new AppError("compiler_unavailable", 503, "Script compiler unavailable; retry later");
	});
	let bytes = 0;
	const chunks: Uint8Array[] = [];
	if (response.body)
		for await (const chunk of response.body) {
			bytes += chunk.byteLength;
			if (bytes > 6291456) {
				await response.body.cancel().catch(() => {});
				throw new AppError("compiler_response_invalid", 503, "Script compiler returned an invalid response");
			}

			chunks.push(chunk);
		}

	let value: unknown;
	try {
		value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
	} catch {
		throw new AppError("compiler_response_invalid", 503, "Script compiler returned an invalid response");
	}

	if (!response.ok) {
		const failure = z.object({ error: z.object({ code: z.literal("compilation_failed"), diagnostics: z.array(diagnosticSchema).max(20) }) }).safeParse(value);
		if (failure.success) throw new CompilationError(failure.data.error.diagnostics);
		throw new AppError("compiler_unavailable", 503, "Script compiler unavailable; retry later");
	}

	const compiled = compiledStageSchema.safeParse(value);
	if (!compiled.success) throw new AppError("compiler_response_invalid", 503, "Script compiler returned an invalid response");

	return compiled.data;
}

import { packWire, unpackWire } from "../../contracts/src/wire.ts";
import type { ExecuteOptions, ExecutionResult } from "../../../apps/executor/src/supervisor.ts";
import { validateDecision } from "../../contracts/src/lifecycle.ts";
import { scriptUsageSchema, type ScriptUsage } from "../../contracts/src/usage.ts";

/** A script that ran and failed still used compute; `usage` hands it to the meter and never reaches an API response. */
export class ScriptRunError extends AppError {
	constructor(
		code: string,
		message: string,
		readonly usage: ScriptUsage | undefined,
	) {
		super(code, 502, message);
	}
}

function reportedUsage(value: unknown) {
	return scriptUsageSchema.safeParse((value as { usage?: unknown } | null)?.usage).data;
}

export async function executeSource(config: ExecutorTarget, options: ExecuteOptions & { dryRun?: boolean }): Promise<ExecutionResult> {
	requireExecutor(config);
	const controller = AbortSignal.timeout((options.deadlineMs ?? (options.stage.startsWith("ingress") ? 2000 : 30000)) + 2000);
	const signal = options.signal ? AbortSignal.any([options.signal, controller]) : controller;
	const response = await fetch(new URL("/execute", config.executorUrl), {
		method: "POST",
		headers: { authorization: "Bearer " + config.executorToken, "content-type": "application/json" },
		body: JSON.stringify({
			wire: 1,
			stage: options.stage,
			bundle: options.bundle,
			input: packWire(options.input),
			group: options.group,
			deadlineMs: options.deadlineMs,
			maxFetches: options.maxFetches,
			dryRun: options.dryRun,
		}),
		signal,
	}).catch(() => {
		throw new AppError("executor_unavailable", 503, "Script execution unavailable");
	});
	let bytes = 0;
	const chunks: Uint8Array[] = [];
	try {
		if (response.body)
			for await (const chunk of response.body) {
				bytes += chunk.byteLength;
				if (bytes > 16777216) throw Error("response limit");
				chunks.push(chunk);
			}
	} catch {
		throw new AppError("executor_response_invalid", 502, "Script execution returned an invalid response");
	}

	let raw: unknown;
	try {
		raw = JSON.parse(Buffer.concat(chunks).toString("utf8"));
	} catch {
		throw new AppError("executor_response_invalid", 502, "Script execution returned an invalid response");
	}

	if (!response.ok) throw new ScriptRunError("execution_failed", "Script execution failed", reportedUsage(raw));
	let usage: ScriptUsage | undefined;
	try {
		const result = unpackWire(raw) as ExecutionResult;
		usage = reportedUsage(result);
		validateDecision(options.stage, result.decision);
		if (!Array.isArray(result.logs) || !Number.isFinite(result.durationMs)) throw Error("invalid result");

		return { ...result, usage };
	} catch {
		throw new ScriptRunError("executor_response_invalid", "Script execution returned an invalid response", usage);
	}
}
