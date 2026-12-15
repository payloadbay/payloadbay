/**
 * What the dashboard needs to know about the Crane agent: its install and start commands per platform, and the
 * project credentials (one per running Crane) as the API returns them.
 */

/** The Crane release the dashboard's commands pin. */
export const craneVersion = "0.1.0";

export const craneImage = "ghcr.io/payloadbay/crane:" + craneVersion;

/** Installation in the Crane repository: Homebrew, winget, install scripts, packages and images. */
export const craneInstallUrl = "https://github.com/payloadbay/crane#install";

/** The Crane guide: quick start, several targets on one Crane, configuration and troubleshooting. */
export const craneGuideUrl = "https://github.com/payloadbay/payloadbay/blob/master/docs/crane/README.md";

export const craneTroubleshootingUrl = craneGuideUrl + "#troubleshooting";

/** A project Crane credential: one token, one running Crane, the targets it serves. */
export type CraneCredential = {
	id: string;
	projectId: string;
	name: string | null;
	createdAt: string;
	lastSeenAt: string | null;
	state: "never_connected" | "connected" | "disconnected";
	targets: {
		id: string;
		name: string;
		deliveryUrl: string | null;
		groupId: string;
		groupName: string;
	}[];
};

/**
 * When the targets just added to a Crane receive events, by its real connection state: a Crane that never connected
 * or is disconnected serves nothing yet.
 */
export function craneServesNote(state: CraneCredential["state"], count = 1) {
	const subject = count === 1 ? "It receives" : "They receive";
	if (state === "connected") return `${subject} events from the Crane's next heartbeat.`;
	if (state === "disconnected") return `${subject} events once the Crane reconnects.`;

	return `${subject} events once the Crane connects.`;
}

/** The name to show for a Crane. Older credentials have none; they are named after their only target. */
export function craneDisplayName(credential: Pick<CraneCredential, "name" | "targets">) {
	if (credential.name) return credential.name;
	if (credential.targets.length === 1) return "Crane for " + credential.targets[0]!.name;

	return "Unnamed Crane";
}

const loopbackNames = new Set(["localhost", "localhost.", "[::1]", "127.0.0.1"]);

/**
 * The Payload Bay address for `PAYLOADBAY_URL`. Crane accepts plain HTTP only for the literal loopback addresses
 * `127.0.0.1` and `[::1]`, so a local instance opened as `http://localhost:3310` (or `*.localhost`) is written as
 * `http://127.0.0.1:3310`. HTTPS addresses stay as they are.
 */
export function craneServerUrl(origin: string) {
	let url: URL;
	try {
		url = new URL(origin);
	} catch {
		return origin;
	}

	if (url.protocol !== "http:") return url.origin;

	const host = url.hostname.toLowerCase();
	if (host === "[::1]" || host === "127.0.0.1") return url.origin;
	if (loopbackNames.has(host) || host.endsWith(".localhost")) url.hostname = "127.0.0.1";

	return url.origin;
}

/** Whether a URL names this machine, which inside a container means the container itself. */
export function isLoopbackUrl(value: string) {
	try {
		const host = new URL(value).hostname.toLowerCase();

		return loopbackNames.has(host) || host.endsWith(".localhost");
	} catch {
		return false;
	}
}

export type CranePlatform = "unix" | "windows" | "docker" | "compose";

export const cranePlatforms: { id: CranePlatform; label: string }[] = [
	{ id: "unix", label: "macOS, Linux" },
	{ id: "windows", label: "Windows" },
	{ id: "docker", label: "Docker" },
	{ id: "compose", label: "Compose" },
];

export type CraneCommandInput = {
	/** `PAYLOADBAY_URL`, already passed through `craneServerUrl`. */
	server: string;
	/** The token when it was just created; a placeholder otherwise. */
	token?: string;
	/** A local URL for a target that has none (`PAYLOADBAY_CRANE_TARGET`). */
	fallbackTarget?: string;
};

/** Highlighter ids; PowerShell is shown as plain text, since the highlighter bundle has no grammar for it. */
export type CraneLanguage = "shellscript" | "yaml" | "text";

export type CraneCommands = {
	/** How to get the binary; absent where the image is the install. */
	install?: { code: string; language: CraneLanguage };
	run: { code: string; language: CraneLanguage };
	/** A second file the run step needs, such as the Compose `.env`. */
	extra?: { title: string; code: string; language: "shellscript" };
};

const tokenPlaceholder = "<your Crane token>";

/** The install and start commands for one platform, ready to paste: the token is written in when it is known. */
export function craneCommands(platform: CranePlatform, { server, token, fallbackTarget }: CraneCommandInput): CraneCommands {
	const secret = token ?? tokenPlaceholder;

	if (platform === "windows") {
		const env = [`$env:PAYLOADBAY_URL = '${server}'`, `$env:PAYLOADBAY_CRANE_TOKEN = '${secret}'`, ...(fallbackTarget ? [`$env:PAYLOADBAY_CRANE_TARGET = '${fallbackTarget}'`] : [])];

		return {
			install: {
				code: [`$Version = 'v${craneVersion}'`, 'Invoke-WebRequest -UseBasicParsing -OutFile install.ps1 "https://github.com/payloadbay/crane/releases/download/$Version/install.ps1"', "powershell -NoProfile -ExecutionPolicy Bypass -File .\\install.ps1 -Version $Version"].join("\n"),
				language: "text",
			},
			run: { code: [...env, '& "$env:LOCALAPPDATA\\crane\\crane.exe"'].join("\n"), language: "text" },
		};
	}

	if (platform === "docker") {
		const lines = ["docker run --rm --add-host=host.docker.internal:host-gateway", `  -e PAYLOADBAY_URL=${server}`, `  -e PAYLOADBAY_CRANE_TOKEN=${secret}`, ...(fallbackTarget ? [`  -e PAYLOADBAY_CRANE_TARGET=${fallbackTarget}`] : []), `  ${craneImage}`];

		return { run: { code: lines.join(" \\\n"), language: "shellscript" } };
	}

	if (platform === "compose") {
		const environment = [`      PAYLOADBAY_URL: ${server}`, "      PAYLOADBAY_CRANE_TOKEN: ${PAYLOADBAY_CRANE_TOKEN}", ...(fallbackTarget ? [`      PAYLOADBAY_CRANE_TARGET: ${fallbackTarget}`] : [])];

		return {
			run: {
				code: ["services:", "  crane:", `    image: ${craneImage}`, "    restart: unless-stopped", "    environment:", ...environment, "    stop_grace_period: 15s"].join("\n"),
				language: "yaml",
			},
			extra: { title: ".env next to compose.yaml", code: "PAYLOADBAY_CRANE_TOKEN=" + secret, language: "shellscript" },
		};
	}

	return {
		install: { code: "brew install payloadbay/tap/crane", language: "shellscript" },
		run: { code: [`export PAYLOADBAY_URL=${server}`, `export PAYLOADBAY_CRANE_TOKEN=${secret}`, ...(fallbackTarget ? [`export PAYLOADBAY_CRANE_TARGET=${fallbackTarget}`] : []), "crane"].join("\n"), language: "shellscript" },
	};
}
