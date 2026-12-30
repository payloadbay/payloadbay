import { createPublicKey, verify } from "node:crypto";
import { z } from "zod";

const prefix = "payloadbay1";

const licenseSchema = z
	.object({
		edition: z.enum(["business", "enterprise"]),
		holder: z.string().trim().min(1).max(200),
		expiresAt: z.iso.datetime(),
	})
	.strict();

export type License = z.infer<typeof licenseSchema>;

/**
 * The license in a key signed by one of `publicKeys` (base64 SPKI), or null. Expiry is left to the caller.
 * A key is `payloadbay1.<license as JSON>.<Ed25519 signature>`, both parts base64url; the signature covers everything before it.
 */
export function readLicenseKey(key: string, publicKeys: readonly string[]): License | null {
	const [head, payload, signature, ...rest] = key.split(".");
	if (head !== prefix || !payload || !signature || rest.length) return null;
	const body = Buffer.from(head + "." + payload);
	const signed = publicKeys.some((publicKey) => verify(null, body, createPublicKey({ key: Buffer.from(publicKey, "base64"), format: "der", type: "spki" }), Buffer.from(signature, "base64url")));
	if (!signed) return null;

	try {
		return licenseSchema.parse(JSON.parse(Buffer.from(payload, "base64url").toString("utf8")));
	} catch {
		return null;
	}
}
