import { z } from "zod";
import { licenseGraceDays, type Edition } from "../../../contracts/src/editions.ts";
import { AppError } from "../../../contracts/src/errors.ts";

/** What the license service last said, kept next to the key. */
export type LicenseActivation = {
	instanceId: string;
	edition: Exclude<Edition, "free">;
	checkedAt: string;
	ended: boolean;
};

type Service = { url: string; products: Record<string, LicenseActivation["edition"]> };

/** Creem sells the licenses. Our license server checks them there and also knows which subscriptions ended. Test keys only work in development builds, live keys only in published ones. */
const live: Service = {
	url: "https://licenses.payloadbay.dev",
	products: {
		prod_7ABVaMMRGAm1Vmn0HPgWCh: "registered",
		prod_1okxSKdOAslml4uVNSBMb9: "business",
		prod_6ptSvzkyYTl1Ep8H043Cux: "business",
	},
};

const test: Service = {
	url: "https://test-api.creem.io",
	products: {
		prod_5EdIam2o03bm364dXvz93f: "registered",
		prod_1HfmbhS2TRcj4tAftRRzqN: "business",
	},
};

function service(): Service {
	if (process.env.PAYLOADBAY_DEVELOPMENT_LICENSES !== "true") return live;

	return { ...test, url: process.env.PAYLOADBAY_LICENSE_API_URL || test.url };
}

export function isOnlineKey(key: string) {
	return /^[A-Z0-9]{5}(-[A-Z0-9]{5}){4}$/i.test(key);
}

export function worksUntil(activation: LicenseActivation) {
	return new Date(Date.parse(activation.checkedAt) + licenseGraceDays * 86_400_000).toISOString();
}

const licenseSchema = z.object({
	product_id: z.string(),
	status: z.string(),
	instance: z.object({ id: z.string().min(1), status: z.string() }),
});

const refusalSchema = z.object({ message: z.array(z.string()) });

/** Null when nobody answered, or the answer says nothing about the license. */
async function ask(action: "activate" | "validate" | "deactivate", body: Record<string, string>) {
	try {
		const response = await fetch(`${service().url}/v1/client/licenses/${action}`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
			redirect: "error",
			signal: AbortSignal.timeout(15_000),
		});
		if (response.status === 429 || response.status >= 500) return null;

		return { status: response.status, body: (await response.json()) as unknown };
	} catch {
		return null;
	}
}

/** Uses up one of the installations the key allows. */
export async function activateOnline(key: string, installationId: string): Promise<LicenseActivation> {
	const answer = await ask("activate", { key, instance_name: "Payload Bay " + installationId });
	if (!answer) throw new AppError("license_unavailable", 503, "The license couldn't be checked. Make sure this server can reach licenses.payloadbay.dev, then try again");
	if (answer.status === 404) throw invalidKey();
	const license = licenseSchema.safeParse(answer.body);
	if (answer.status !== 200 || !license.success) {
		const reasons = refusalSchema.safeParse(answer.body).data?.message.join(" ") ?? "";
		if (/limit/i.test(reasons)) throw new AppError("license_in_use", 409, "This license is already used on as many installations as it allows. Remove it from one of them first");
		throw new AppError("license_expired", 400, "This license has ended");
	}

	const edition = service().products[license.data.product_id];
	if (!edition) {
		await deactivateOnline(key, license.data.instance.id);
		throw invalidKey();
	}

	return {
		instanceId: license.data.instance.id,
		edition,
		checkedAt: new Date().toISOString(),
		ended: false,
	};
}

export function invalidKey() {
	return new AppError("invalid_license", 400, "This license key is not valid. Check that you copied all of it");
}

/** The new state, or null when there was no clear answer and the last one still counts. An unknown key counts as unclear, because a setting at the license service can cause it too. */
export async function checkOnline(key: string, activation: LicenseActivation): Promise<LicenseActivation | null> {
	const answer = await ask("validate", { key, instance_id: activation.instanceId });
	const license = answer?.status === 200 ? licenseSchema.safeParse(answer.body).data : undefined;
	if (!license) return null;
	const edition = service().products[license.product_id];
	const active = Boolean(edition) && license.status === "active" && license.instance.status === "active";

	return {
		instanceId: activation.instanceId,
		edition: edition ?? activation.edition,
		checkedAt: new Date().toISOString(),
		ended: !active,
	};
}

/** Frees the installation for another one. True when the license service confirmed it. */
export async function deactivateOnline(key: string, instanceId: string) {
	return (await ask("deactivate", { key, instance_id: instanceId }))?.status === 200;
}
