import { z } from "zod";

/** Self-hosted editions in ascending order; each includes everything in the one before it. */
export const editions = ["free", "business", "enterprise"] as const;

export type Edition = (typeof editions)[number];

export type PaidEdition = Exclude<Edition, "free">;

export const editionNames: Record<Edition, string> = {
	free: "Free",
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

export const licenseInput = z.object({ key: z.string().trim().min(1).max(4096) }).strict();

export const licenseStateSchema = z.object({
	/** What works right now: `free` without a license or after it expired. */
	edition: z.enum(editions),
	license: z
		.object({
			edition: z.enum(["business", "enterprise"]),
			holder: z.string(),
			expiresAt: z.iso.datetime(),
			expired: z.boolean(),
		})
		.nullable(),
});

export type LicenseState = z.infer<typeof licenseStateSchema>;
