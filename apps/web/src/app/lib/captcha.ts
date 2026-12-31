import type { Cap } from "cap-widget";

/** Longer than any phone needs. After that the server is unreachable or blocked, and waiting on does not help. */
const longestCheck = 60_000;

let solver: Promise<Cap> | undefined;

async function load(endpoint: string) {
	const assets = new URL("/assets/", endpoint);
	// Without these the widget would fetch its parts from a public CDN.
	window.CAP_CUSTOM_WASM_URL = new URL("cap_wasm_bg.wasm", assets).href;
	window.CAP_CUSTOM_HASHWX_URL = new URL("hashwx.wasm", assets).href;
	window.CAP_PAKO_URL = new URL("pako_inflate.min.js", assets).href;
	// The check's own script runs in a frame that cannot reach this page, its cookies or its storage.
	window.CAP_ISOLATE = true;
	const nonce = document.querySelector<HTMLScriptElement>("script[nonce]")?.nonce;
	if (nonce) {
		window.CAP_SCRIPT_NONCE = nonce;
		window.CAP_CSS_NONCE = nonce;
	}

	const { default: Widget } = await import("cap-widget");

	return new Widget({ apiEndpoint: endpoint });
}

/** Solves the security check in the background and returns a token for one request. The visitor has nothing to click. */
export async function solveCaptcha(endpoint: string) {
	solver ??= load(endpoint);
	try {
		const cap = await solver;
		const timeout = new Promise<never>((_, reject) => setTimeout(reject, longestCheck, Error("The security check took too long")));
		const { token } = await Promise.race([cap.solve(), timeout]);
		// A token works once, so the next request must not get the same one again.
		cap.reset();

		return token;
	} catch (error) {
		const failed = solver;
		solver = undefined;
		const [loaded] = await Promise.allSettled([failed]);
		if (loaded.status === "fulfilled") loaded.value?.widget.remove();
		throw error;
	}
}
