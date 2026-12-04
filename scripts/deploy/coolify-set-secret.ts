/**
 * Stores one secret in a local .env file and as an environment variable of a Coolify application, without the value ever
 * appearing on screen, in shell history, in logs or in this process's output.
 *
 *   bun scripts/deploy/coolify-set-secret.ts --name USESEND_API_KEY --app <application-uuid> --url https://coolify.example.com
 *
 * The secret (and the Coolify token, unless COOLIFY_TOKEN is already set) is read from a hidden prompt on a real terminal.
 * Nothing is accepted on the command line or from a pipe, because both can leak into history or process listings.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Replaces `NAME=...` in .env text, or appends it. Values with spaces or shell-significant characters are double-quoted. */
export function upsertEnvLine(contents: string, name: string, value: string) {
	if (!/^[A-Z][A-Z0-9_]*$/.test(name)) throw Error("Invalid variable name");
	if (/[\r\n]/.test(value)) throw Error("The value must be a single line");
	const rendered = /^[A-Za-z0-9_./:@+=-]+$/.test(value) ? value : `"${value.replace(/(["\\$`])/g, "\\$1")}"`;
	const line = `${name}=${rendered}`;
	const lines = contents === "" ? [] : contents.replace(/\n$/, "").split("\n");
	const index = lines.findIndex((existing) => existing.startsWith(`${name}=`));
	if (index === -1) lines.push(line);
	else lines[index] = line;

	return lines.join("\n") + "\n";
}

type Fetcher = typeof fetch;

type CoolifyEnvOptions = {
	baseUrl: string;
	applicationUuid: string;
	token: string;
	name: string;
	value: string;
	fetcher?: Fetcher;
};

/** Updates the variable on the application, creating it when it does not exist yet. Only status codes are ever reported. */
export async function setCoolifyEnv(options: CoolifyEnvOptions) {
	const fetcher = options.fetcher ?? fetch;
	const base = options.baseUrl.replace(/\/+$/, "");
	const url = `${base}/api/v1/applications/${encodeURIComponent(options.applicationUuid)}/envs`;
	const headers = { authorization: `Bearer ${options.token}`, "content-type": "application/json", accept: "application/json" };
	const body = JSON.stringify({
		key: options.name,
		value: options.value,
		is_preview: false,
		is_literal: true,
		is_shown_once: true,
	});
	const updated = await fetcher(url, {
		method: "PATCH",
		headers,
		body,
		signal: AbortSignal.timeout(15000),
	});
	if (updated.ok) return "updated" as const;
	if (updated.status !== 404) throw Error(`Coolify refused the update (HTTP ${updated.status})`);
	const created = await fetcher(url, {
		method: "POST",
		headers,
		body,
		signal: AbortSignal.timeout(15000),
	});
	if (!created.ok) throw Error(`Coolify refused the new variable (HTTP ${created.status})`);

	return "created" as const;
}

/** Reads one line from the terminal without echoing it. Refuses to run unless stdin is an interactive terminal. */
export function hiddenPrompt(label: string): Promise<string> {
	return new Promise((resolvePrompt, reject) => {
		const stdin = process.stdin;
		if (!stdin.isTTY) return reject(Error("A secret can only be entered at an interactive terminal"));
		process.stderr.write(label);
		let value = "";
		stdin.setRawMode(true);
		stdin.resume();
		stdin.setEncoding("utf8");

		const finish = (error?: Error) => {
			stdin.setRawMode(false);
			stdin.pause();
			stdin.removeListener("data", onData);
			process.stderr.write("\n");
			if (error) reject(error);
			else resolvePrompt(value);
		};

		const onData = (chunk: string) => {
			for (const char of chunk) {
				if (char === "\r" || char === "\n") return finish();
				if (char === "\u0003") return finish(Error("Cancelled"));
				if (char === "\u007f" || char === "\b") value = value.slice(0, -1);
				else if (char >= " ") value += char;
			}
		};

		stdin.on("data", onData);
	});
}

function argument(name: string) {
	const index = process.argv.indexOf(`--${name}`);

	return index === -1 ? undefined : process.argv[index + 1];
}

async function main() {
	const name = argument("name") ?? "USESEND_API_KEY";
	const applicationUuid = argument("app");
	const baseUrl = argument("url") ?? process.env.COOLIFY_URL;
	const envFile = resolve(argument("env-file") ?? ".env");
	if (!applicationUuid || !baseUrl) throw Error("Usage: coolify-set-secret.ts --app <application-uuid> --url <coolify-url> [--name VARIABLE] [--env-file .env]");
	if (!/^https?:\/\//.test(baseUrl)) throw Error("The Coolify URL must start with https:// or http://");
	const directory = dirname(envFile);
	const ignored = spawnSync("git", ["check-ignore", "-q", envFile], { cwd: directory });
	if (ignored.status !== 0) throw Error(`Refusing to write ${envFile}: it is not ignored by Git. Add it to .gitignore first.`);

	const value = await hiddenPrompt(`${name} (hidden): `);
	if (!value) throw Error("No value entered");
	const token = process.env.COOLIFY_TOKEN || (await hiddenPrompt("Coolify API token (hidden): "));
	if (!token) throw Error("No Coolify token provided");

	const contents = existsSync(envFile) ? readFileSync(envFile, "utf8") : "";
	const temporary = join(directory, `.env.${process.pid}.tmp`);
	writeFileSync(temporary, upsertEnvLine(contents, name, value), { mode: 0o600 });
	chmodSync(temporary, 0o600);
	renameSync(temporary, envFile);
	console.error(`Wrote ${name} to ${envFile} (value not shown).`);

	const result = await setCoolifyEnv({
		baseUrl,
		applicationUuid,
		token,
		name,
		value,
	});
	console.error(`${result === "created" ? "Created" : "Updated"} ${name} on the Coolify application (value not shown). Redeploy the application for it to take effect.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	main().catch((error: Error) => {
		console.error(error.message);
		process.exit(1);
	});
}
