import { z } from "zod";

/** Self-hosted editions in ascending order; each includes everything in the one before it. */
export const editions = ["free", "registered", "business", "enterprise"] as const;

export type Edition = (typeof editions)[number];

export const editionNames: Record<Edition, string> = {
	free: "Free",
	registered: "Registered",
	business: "Business",
	enterprise: "Enterprise",
};

/** The smaller of two editions: a plan never opens more than the instance is licensed for. */
export function lowerEdition(a: Edition, b: Edition) {
	return includesEdition(a, b) ? b : a;
}

export function includesEdition(active: Edition, needed: Edition) {
	return editions.indexOf(active) >= editions.indexOf(needed);
}

/** The edition a role needs before it can be newly given to someone. */
export function roleEdition(role: string): Edition {
	if (role === "owner") return "free";

	return role === "custom" ? "enterprise" : "business";
}

/** How far back the audit log can be read with a free registration. */
export const registeredAuditDays = 7;

/** What someone has to get before a feature works. Hosted organizations have plans, and none of them is called Registered. */
export function neededEdition(needed: Edition, basis: "plan" | "license") {
	if (basis === "plan") return `the ${editionNames[needed === "registered" ? "business" : needed]} plan`;

	return needed === "registered" ? "a free Registered license" : `${needed === "enterprise" ? "an" : "a"} ${editionNames[needed]} license`;
}

/** An online license keeps working for this long while the license service can't be reached. */
export const licenseGraceDays = 14;

export const licenseInput = z.object({ key: z.string().trim().min(1).max(4096) }).strict();

export const licenseStateSchema = z.object({
	/** What works right now: `free` without a license or after it ended. */
	edition: z.enum(editions),
	license: z
		.object({
			edition: z.enum(["registered", "business", "enterprise"]),
			/** Named in an offline license only. */
			holder: z.string().nullable(),
			/** Null while an online license renews. */
			expiresAt: z.iso.datetime().nullable(),
			/** The license no longer counts. */
			expired: z.boolean(),
			/** Null for an offline license, which is never checked anywhere else. */
			online: z
				.object({
					/** The last time the license service confirmed the license. */
					checkedAt: z.iso.datetime(),
					/** Until when it works without another confirmation. */
					worksUntil: z.iso.datetime(),
					/** The license service said that the license ended, as opposed to not answering. */
					ended: z.boolean(),
				})
				.nullable(),
		})
		.nullable(),
});

export type LicenseState = z.infer<typeof licenseStateSchema>;
