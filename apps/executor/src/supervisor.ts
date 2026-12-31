import { notificationFetch } from "./notification-fetch.ts";
import { packWire, unpackWire, wireRuntimeSource } from "../../../packages/contracts/src/wire.ts";
import { workerdConfig } from "./workerd-config.ts";
import { measureProcess, type ProcessMeasurement } from "./measure.ts";
import type { ScriptUsage } from "../../../packages/contracts/src/usage.ts";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { createServer as createHttpServer, request as httpRequest, type IncomingMessage } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";

export class ExecutionError extends Error {
	/** What the run used before it failed; absent when no runtime was started. */
	usage?: ScriptUsage;

	constructor(public readonly code: string) {
		super(code);
	}
}

export type ExecuteOptions = {
	bundle: string;
	stage: string;
	input: Record<string, unknown>;
	deadlineMs?: number;
	memoryBytes?: number;
	logBytes?: number;
	maxFetches?: number;
	/** Whose run this is. Runs of one group cannot take every ingress slot or fill the queue. */
	group?: string;
	signal?: AbortSignal;
};

export type ExecutionResult = {
	decision: unknown;
	logs: { level: string; message: string; data?: unknown }[];
	peakRssBytes: number;
	durationMs: number;
	/** Measured compute of this run. A pipeline result carries none, because its caller meters every run. */
	usage?: ScriptUsage;
};

/**
 * Every run listens on its own port, and the built-in fetch keeps connection state for every port it
 * has ever contacted. In this long-lived process that grows until it runs out of memory, so calls to
 * a run's runtime use a connection of their own that closes with the response.
 */
function runtimeRequest(port: number, path: string, signal: AbortSignal, body?: string) {
	return new Promise<IncomingMessage>((resolve, reject) => {
		const request = httpRequest(
			{
				host: "127.0.0.1",
				port,
				path,
				method: body === undefined ? "GET" : "POST",
				agent: false,
				signal,
			},
			resolve,
		);
		request.on("error", reject);
		request.end(body);
	});
}

export async function execute(options: ExecuteOptions): Promise<ExecutionResult> {
	const dir = await mkdtemp(join(tmpdir(), "payloadbay-run-"));
	let child: ChildProcess | undefined;
	let output = "";
	let measurement: ProcessMeasurement | undefined;
	const started = performance.now();
	const token = randomBytes(32).toString("hex");
	let fetches = 0;
	const abort = new AbortController();
	const runAbort = new AbortController();
	let stoppedCode = "deadline_exceeded";
	const deadlineTimer = setTimeout(() => runAbort.abort(), options.deadlineMs ?? (options.stage.startsWith("ingress") ? 2000 : 30000));

	const cancel = () => {
		stoppedCode = "cancelled";
		runAbort.abort();
	};

	options.signal?.addEventListener("abort", cancel, { once: true });
	if (options.signal?.aborted) cancel();
	const proxy = createHttpServer(async (req, res) => {
		try {
			const supplied = Buffer.from(req.headers.authorization ?? "");
			const expected = Buffer.from(token);
			if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
				res.writeHead(401).end();

				return;
			}

			const chunks: Buffer[] = [];
			let total = 0;
			for await (const chunk of req) {
				total += chunk.length;
				if (total > 1572864) throw Error("request_limit");
				chunks.push(chunk);
			}

			const payload = unpackWire(JSON.parse(Buffer.concat(chunks).toString("utf8"))) as {
				target: unknown;
				input: unknown;
				url: string;
				method: string;
				headers: Record<string, string>;
				body: string;
			};
			// Only notification scripts reach the network; a route's events are delivered by its target group.
			if (options.stage !== "notification") throw Error("direct_fetch_disabled");
			if (++fetches > (options.maxFetches ?? 8)) throw Error("fetch_quota");
			const url = new URL(payload.url);
			if (!["http:", "https:"].includes(url.protocol)) throw Error("invalid_target");
			const requestOptions = {
				method: payload.method,
				headers: payload.headers,
				body: ["GET", "HEAD"].includes(payload.method) ? undefined : Buffer.from(payload.body, "base64"),
				redirect: "manual" as const,
				signal: AbortSignal.any([abort.signal, AbortSignal.timeout(10000)]),
			};
			const response =
				options.stage === "notification"
					? await notificationFetch(
							url,
							requestOptions,
							(process.env.PAYLOADBAY_NOTIFICATION_ALLOWED_HOSTS ?? "")
								.split(",")
								.map((host) => host.trim().toLowerCase())
								.filter(Boolean),
						)
					: await fetch(url, requestOptions);
			let size = 0;
			const parts: Buffer[] = [];
			if (response.body)
				for await (const piece of response.body) {
					size += piece.byteLength;
					if (size > 1048576) throw Error("response_limit");
					parts.push(Buffer.from(piece));
				}

			res.setHeader("content-type", "application/json");
			res.end(JSON.stringify(packWire({ status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.concat(parts).toString("base64") })));
		} catch {
			res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: "fetch_failed" }));
		}
	});
	proxy.listen(0, "127.0.0.1");
	await once(proxy, "listening");
	const proxyPort = (proxy.address() as { port: number }).port;
	try {
		let socketPort: number | undefined;
		await writeFile(join(dir, "bundle.js"), options.bundle, { mode: 0o600 });
		await writeFile(join(dir, "wire.js"), wireRuntimeSource, { mode: 0o600 });
		await writeFile(
			join(dir, "main.js"),
			`import handler from './bundle.js';
 import {packWire,unpackWire} from './wire.js';
 const encode=bytes=>{const value=new Uint8Array(bytes);let text='';for(let i=0;i<value.length;i+=32768)text+=String.fromCharCode(...value.subarray(i,i+32768));return btoa(text);};
 const decode=value=>Uint8Array.from(atob(value),char=>char.charCodeAt(0));
 export default {async fetch(request,env){
  if(new URL(request.url).pathname==='/health')return new Response('ready');
  const bridge=async(path,value)=>{const response=await env.REQUEST.fetch('http://bridge'+path,{method:'POST',headers:{authorization:env.TOKEN,'content-type':'application/json'},body:JSON.stringify(packWire(value))});if(!response.ok)throw Error('fetch_failed');return unpackWire(await response.json());};
  globalThis.fetch=async(input,init)=>{const outbound=new Request(input,init);const result=await bridge('/fetch',{url:outbound.url,method:outbound.method,headers:Object.fromEntries(outbound.headers),body:encode(await outbound.arrayBuffer())});return new Response(result.status===204||result.status===304?null:decode(result.body),{status:result.status,headers:result.headers});};
  const logs=[];let logSize=0,logExceeded=false;
  try{const input=unpackWire(await request.json());
   const secrets=[...Object.values(input.secrets??{}),...(input.kind?.startsWith('auth.')?[input.message?.code,input.message?.action?.url]:[])].filter(value=>typeof value==='string'&&value.length>0);
   const redact=(value,depth=0)=>{if(depth>30)throw Error('log nesting limit');if(typeof value==='string'){for(const secret of secrets)value=value.split(secret).join('[redacted]');return value;}if(Array.isArray(value))return value.map(item=>redact(item,depth+1));if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([key,item])=>[redact(key),redact(item,depth+1)]));return value;};
   const emit=level=>(message,data)=>{const text=JSON.stringify({level,message:redact(String(message)),data:redact(data)});const size=new TextEncoder().encode(text).length;if(logSize+size>${options.logBytes ?? 16384}){logExceeded=true;throw Error('log quota exceeded');}logSize+=size;logs.push(JSON.parse(text));};
   input.log={info:emit('info'),warn:emit('warn'),error:emit('error')};
   let targets;input.setTarget=(...names)=>{const list=names.flat();if(!list.length||list.some(name=>typeof name!=='string'||!name.trim()))throw Error('setTarget needs one or more target names');targets=list;};
   input.accept=value=>({kind:'accept',...value,...(targets?{targets}:{})});input.reject=response=>({kind:'reject',response});input.respondOnly=response=>({kind:'respondOnly',response});
   input.continue=patch=>({kind:'continue',...(patch===undefined?{}:{patch})});
   input.email=message=>({kind:'email',message});
   input.complete=value=>({kind:'complete',...(value?.event?{event:value.event}:{}),...(targets?{targets}:{})});input.retry=value=>({kind:'retry',...value});input.fail=value=>({kind:'fail',...value});
   console.log=input.log.info;console.info=input.log.info;console.warn=input.log.warn;console.error=input.log.error;
   const decision=await handler(input);if(logExceeded)return Response.json({error:'log_limit_exceeded'});
   return Response.json(packWire({decision,logs}));
  }catch{return Response.json({error:logExceeded?'log_limit_exceeded':'execution_error'});}
 }};`,
			{ mode: 0o600 },
		);
		await writeFile(join(dir, "deny.js"), "export default {fetch(){return new Response('direct networking unavailable',{status:403})}};", { mode: 0o600 });
		await writeFile(join(dir, "config.capnp"), workerdConfig(0, proxyPort, token), { mode: 0o600 });
		const binary = process.env.WORKERD_BINARY ?? createRequire(import.meta.url)("workerd").default;
		child = spawn(binary, ["serve", join(dir, "config.capnp"), "--control-fd=3"], {
			cwd: dir,
			env: { PATH: process.env.PATH, NODE_ENV: "production", NODE_V8_COVERAGE: "" },
			detached: true,
			stdio: ["ignore", "pipe", "pipe", "pipe"],
		});
		// The child binds port zero atomically and reports its actual bound port.
		// Probing a free port and releasing it before spawn lets another process take it.
		let control = "";
		child.stdio[3]?.on("data", (data: Buffer) => {
			if (socketPort !== undefined) return;
			control += data.toString("utf8");
			if (Buffer.byteLength(control) > 4096) {
				stoppedCode = "runtime_startup_failed";
				runAbort.abort();

				return;
			}

			let newline: number;
			while ((newline = control.indexOf("\n")) >= 0) {
				const line = control.slice(0, newline);
				control = control.slice(newline + 1);
				try {
					const notification = JSON.parse(line);
					if (notification.event === "listen" && notification.socket === "http" && Number.isInteger(notification.port) && notification.port > 0 && notification.port <= 65535) socketPort = notification.port;
				} catch {}
			}
		});
		if (child.pid)
			measurement = measureProcess(child.pid, (rssBytes) => {
				if (rssBytes <= (options.memoryBytes ?? 268435456)) return;
				stoppedCode = "memory_limit_exceeded";
				runAbort.abort();
			});

		const capture = (data: Buffer) => {
			if (Buffer.byteLength(output) + data.length > (options.logBytes ?? 16384)) {
				stoppedCode = "log_limit_exceeded";
				runAbort.abort();

				return;
			}

			output += data.toString();
		};

		child.stdout?.on("data", capture);
		child.stderr?.on("data", capture);
		let ready = false;
		for (let i = 0; i < 100; i++) {
			if (child.exitCode !== null || child.signalCode !== null) throw new ExecutionError("runtime_startup_failed");
			if (runAbort.signal.aborted) throw new ExecutionError(stoppedCode);
			if (socketPort === undefined) {
				await new Promise((r) => setTimeout(r, 10));
				continue;
			}

			try {
				(await runtimeRequest(socketPort, "/health", AbortSignal.any([runAbort.signal, AbortSignal.timeout(100)]))).destroy();
				ready = true;
				break;
			} catch {
				await new Promise((r) => setTimeout(r, 10));
			}
		}

		if (!ready || socketPort === undefined) throw new ExecutionError("runtime_startup_failed");
		const response = await runtimeRequest(socketPort, "/execute", runAbort.signal, JSON.stringify(packWire(options.input)));
		const chunks: Buffer[] = [];
		let resultBytes = 0;
		for await (const chunk of response) {
			resultBytes += chunk.byteLength;
			if (resultBytes > 16777216) throw new ExecutionError("result_limit_exceeded");
			chunks.push(chunk);
		}

		const raw = JSON.parse(Buffer.concat(chunks).toString("utf8"));
		const result = (Array.isArray(raw) ? unpackWire(raw) : raw) as { error?: string; decision: unknown; logs: ExecutionResult["logs"] };
		if (result.error) throw new ExecutionError(result.error);
		const outcome = result.decision as { response?: { body?: unknown }; event?: { body?: unknown }; patch?: { event?: { body?: unknown } } } | null;
		for (const body of [outcome?.response?.body, outcome?.event?.body, outcome?.patch?.event?.body]) {
			if ((typeof body === "string" ? Buffer.byteLength(body) : body instanceof Uint8Array ? body.byteLength : 0) > 1048576) throw new ExecutionError("result_limit_exceeded");
		}

		const usage = await measurement?.finish();

		return {
			decision: result.decision,
			logs: result.logs,
			peakRssBytes: measurement?.peakRssBytes ?? 0,
			durationMs: performance.now() - started,
			usage,
		};
	} catch (error) {
		const failure = runAbort.signal.aborted ? new ExecutionError(stoppedCode) : error;
		// The runtime is still alive here, so a run that failed or timed out is measured like any other.
		if (failure instanceof ExecutionError) failure.usage = await measurement?.finish();
		throw failure;
	} finally {
		clearTimeout(deadlineTimer);
		await measurement?.finish();
		options.signal?.removeEventListener("abort", cancel);
		if (child && child.exitCode === null && child.signalCode === null) {
			const exited = once(child, "exit");
			try {
				process.kill(-child.pid!, "SIGKILL");
			} catch {}

			await Promise.race([exited, new Promise((r) => setTimeout(r, 1000))]);
		}

		abort.abort();
		proxy.closeAllConnections();
		await new Promise<void>((r) => proxy.close(() => r()));
		await rm(dir, { recursive: true, force: true });
	}
}

type Lane = "ingress" | "processing" | "notification";

type WaitingRun = { group: string | undefined; start: () => void };

export function createExecutor(limits: { ingressConcurrency: number; processingConcurrency: number; notificationConcurrency?: number }) {
	const maximum: Record<Lane, number> = { ingress: limits.ingressConcurrency, processing: limits.processingConcurrency, notification: limits.notificationConcurrency ?? 1 };
	const running: Record<Lane, (string | undefined)[]> = { ingress: [], processing: [], notification: [] };
	const waiting: Record<Lane, WaitingRun[]> = { ingress: [], processing: [], notification: [] };

	/** One ingress slot always stays free for the others. Processing is shared out by the worker before it gets here. */
	const mayStart = (lane: Lane, group: string | undefined) => {
		if (running[lane].length >= maximum[lane]) return false;
		if (lane !== "ingress" || group === undefined || maximum.ingress < 2) return true;

		return running.ingress.filter((other) => other === group).length < maximum.ingress - 1;
	};

	const startNext = (lane: Lane) => {
		const next = waiting[lane].findIndex((entry) => mayStart(lane, entry.group));
		if (next < 0) return;
		const [entry] = waiting[lane].splice(next, 1);
		running[lane].push(entry.group);
		entry.start();
	};

	return {
		async run(options: ExecuteOptions): Promise<ExecutionResult> {
			const lane: Lane = options.stage === "notification" ? "notification" : options.stage.startsWith("ingress") ? "ingress" : "processing";
			const { group } = options;
			const started = performance.now();
			const deadline = options.deadlineMs ?? (lane === "ingress" ? 2000 : 30000);
			if (mayStart(lane, group)) running[lane].push(group);
			else {
				if (waiting[lane].length >= 16 || (group !== undefined && waiting[lane].filter((entry) => entry.group === group).length >= 8)) throw new ExecutionError("executor_busy");
				await new Promise<void>((resolve, reject) => {
					const settle = () => {
						const index = waiting[lane].indexOf(entry);
						if (index >= 0) waiting[lane].splice(index, 1);
						clearTimeout(timer);
						options.signal?.removeEventListener("abort", cancel);
					};

					const cancel = () => {
						settle();
						reject(new ExecutionError("cancelled"));
					};

					const entry: WaitingRun = {
						group,
						start: () => {
							settle();
							resolve();
						},
					};
					waiting[lane].push(entry);
					const timer = setTimeout(() => {
						settle();
						reject(new ExecutionError("deadline_exceeded"));
					}, deadline);
					options.signal?.addEventListener("abort", cancel, { once: true });
					if (options.signal?.aborted) cancel();
				});
			}

			try {
				return await execute({ ...options, deadlineMs: Math.max(1, deadline - (performance.now() - started)) });
			} finally {
				running[lane].splice(running[lane].indexOf(group), 1);
				startNext(lane);
			}
		},
	};
}
