import { generateKeyPairSync } from "node:crypto";
import { expect, test } from "bun:test";
import { includesEdition, roleEdition } from "../../packages/contracts/src/editions.ts";
import { developmentLicenses, developmentPublicKey } from "../../packages/domain/src/ee/development-licenses.ts";
import { readLicenseKey } from "../../packages/domain/src/ee/license-key.ts";
import { licensePublicKeys } from "../../packages/domain/src/ee/licensing.ts";

const license = { edition: "business" as const, holder: "Example GmbH", expiresAt: "2090-06-30T23:59:59Z" };
const key = developmentLicenses.business;
const foreign = generateKeyPairSync("ed25519").publicKey.export({ format: "der", type: "spki" }).toString("base64");

test("a signed key returns exactly what was signed", () => {
	expect(readLicenseKey(key, [foreign, developmentPublicKey])).toEqual(license);
});

test("changed, foreign and malformed keys are rejected", () => {
	const [head, , signature] = key.split(".");
	const upgraded = Buffer.from(JSON.stringify({ ...license, edition: "enterprise" })).toString("base64url");
	expect(readLicenseKey([head, upgraded, signature].join("."), [developmentPublicKey])).toBeNull();
	expect(readLicenseKey(key, [foreign])).toBeNull();
	expect(readLicenseKey(key, [])).toBeNull();
	for (const broken of ["", "hello", key.slice(0, -4), key + ".x", key.replace("payloadbay1", "payloadbay2")]) expect(readLicenseKey(broken, [developmentPublicKey])).toBeNull();
});

test("editions build on each other and Owner is always free", () => {
	expect(includesEdition("enterprise", "business")).toBe(true);
	expect(includesEdition("business", "enterprise")).toBe(false);
	expect(["owner", "admin", "operator", "viewer", "custom"].map(roleEdition)).toEqual(["free", "business", "business", "business", "enterprise"]);
});

test("releases can activate a license and never accept the development key", () => {
	expect(licensePublicKeys.length, "Add the public signing key to licensePublicKeys; limits must not ship without a way to unlock them").toBeGreaterThan(0);
	expect(licensePublicKeys).not.toContain(developmentPublicKey);
	for (const publicKey of licensePublicKeys) expect(readLicenseKey(developmentLicenses.enterprise, [publicKey])).toBeNull();
});
