import { z } from "zod";
import { AppError } from "../../contracts/src/errors.ts";
import type { CaptchaConfig } from "./config.ts";

const answer = z.object({ success: z.boolean() });

/** Asks the Cap server whether a visitor solved the check. A token works once, so a copied one is worthless. */
export async function verifyCaptcha(config: CaptchaConfig, token: unknown) {
	if (typeof token !== "string" || !token || token.length > 2000) throw new AppError("captcha_required", 403, "Complete the security check first");
	let passed: boolean;
	try {
		const response = await fetch(config.url + "siteverify", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ secret: config.secret, response: token }),
			redirect: "error",
			signal: AbortSignal.timeout(8000),
		});
		if (response.status >= 500) throw Error("Cap server error");
		passed = answer.parse(await response.json()).success;
	} catch {
		console.error("Security check server unavailable");
		throw new AppError("captcha_unavailable", 503, "The security check is unavailable right now");
	}

	if (!passed) throw new AppError("captcha_failed", 403, "The security check failed. Try again");
}
