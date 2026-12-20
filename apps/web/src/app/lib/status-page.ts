/** The public status page of the hosted Payload Bay service. */
export const hostedStatusUrl = "https://status.payloadbay.dev";

/**
 * The status page to link from the account menu and sign-in footer. Only an explicitly hosted deployment links it;
 * self-hosted instances and an unset mode show no link, because that page reports the hosted service, not theirs.
 */
export function statusUrlFor(env: Record<string, string | undefined>): string | undefined {
	return env.PAYLOADBAY_DEPLOYMENT_MODE?.trim() === "hosted" ? hostedStatusUrl : undefined;
}
