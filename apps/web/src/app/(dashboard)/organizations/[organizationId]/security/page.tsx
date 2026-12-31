"use client";

import { use, useState } from "react";
import { Card, Description, Label, Switch } from "@heroui/react";
import { IconFingerprint } from "@tabler/icons-react";
import { Page } from "@components/ui/page-header";
import { ErrorState, LoadingState } from "@components/ui/page-state";
import { useDashboard, useEdition } from "@components/shell/dashboard-context";
import { api } from "@lib/api-client";
import { useApiResource } from "@lib/use-api-resource";
import { RefreshHint } from "@components/ui/refresh-hint";
import { notify } from "@lib/feedback";
import { pluralize } from "@lib/format";
import { EditionLink } from "@components/edition-link";
import { includesEdition } from "@contracts/editions";
import { ConfirmDialog } from "@components/ui/confirm-dialog";

type SecurityPolicy = {
	version: number;
	requirePasskey: boolean;
	members?: number;
	withoutPasskey?: { count: number; names: string[] };
};

export default function OrganizationSecurityPage({ params }: { params: Promise<{ organizationId: string }> }) {
	const { organizationId } = use(params);

	const { organizations, reload } = useDashboard();
	const { edition, basis, billingHref } = useEdition({ type: "organization", id: organizationId });

	const organization = organizations.find((item) => item.id === organizationId);
	const name = organization?.name ?? "this organization";

	const resource = useApiResource<SecurityPolicy>("/organizations/" + organizationId + "/security");

	const [busy, setBusy] = useState(false);
	const [confirming, setConfirming] = useState(false);

	const policy = resource.data ?? null;
	const setPolicy = resource.mutate;
	// An active requirement stays, and can always be turned off; only turning it on needs a license.
	const locked = Boolean(policy && !policy.requirePasskey && !includesEdition(edition, "business"));

	/** Saves the switch at once; Undo stores the previous value against the new version. */
	async function apply(current: SecurityPolicy, requirePasskey: boolean, undoable = true) {
		setBusy(true);
		setPolicy({ ...current, requirePasskey });
		try {
			const next = { ...current, ...(await api<SecurityPolicy>("/organizations/" + organizationId + "/security", { method: "PUT", json: { version: current.version, requirePasskey } })) };
			setPolicy(next);
			await reload();
			if (undoable) notify.done(requirePasskey ? "Passkeys are now required" : "Passkeys are no longer required", { undo: requirePasskey || includesEdition(edition, "business") ? () => void apply(next, !requirePasskey, false) : undefined });
		} catch (cause) {
			setPolicy(current);
			notify.failed("Couldn't change the passkey requirement", { description: cause instanceof Error ? cause.message : "Try again.", retry: () => void apply(current, requirePasskey, undoable) });
		} finally {
			setBusy(false);
		}
	}

	return (
		<Page title='Security' description={`Sign-in requirements for ${name}`} actions={<RefreshHint isRefreshing={resource.isRefreshing} />}>
			{!policy ? (
				resource.error ? (
					<ErrorState title='Security settings are unavailable.' description={resource.error.message} retryLabel='Retry security settings' onRetry={() => void resource.refresh()} />
				) : (
					<LoadingState label='Loading security settings…' />
				)
			) : (
				<Card className='flex-row items-start gap-4 p-5'>
					<span aria-hidden='true' className='bg-surface-secondary text-muted flex size-9 shrink-0 items-center justify-center rounded-xl'>
						<IconFingerprint size={20} />
					</span>
					<Switch className='min-w-0 flex-1' isSelected={policy.requirePasskey} isDisabled={busy || locked} onChange={(selected) => (selected && (policy.withoutPasskey?.count ?? 0) > 0 ? setConfirming(true) : void apply(policy, selected))}>
						<Switch.Content className='w-full justify-between gap-4'>
							<Label className='text-left font-medium'>Require a passkey</Label>
							<Switch.Control className='shrink-0'>
								<Switch.Thumb />
							</Switch.Control>
						</Switch.Content>
						<Description className='mt-1 ps-0'>Members without a passkey can&apos;t open {name} until they add one.</Description>
						{policy.withoutPasskey && policy.members !== undefined && <p className={`mt-2 text-sm ${policy.withoutPasskey.count > 0 ? "text-warning" : "text-muted"}`}>{coverage(policy)}</p>}
					</Switch>
				</Card>
			)}
			{/* Outside the switch, so its disabled state neither dims nor blocks the link. */}
			{locked && (
				<p className='text-muted text-sm'>
					Requiring passkeys needs {basis === "plan" ? "the Business plan" : "a Business license"}. <EditionLink basis={basis} billingHref={billingHref} className='text-sm' />
				</p>
			)}
			{policy && (
				<ConfirmDialog isOpen={confirming} onClose={() => setConfirming(false)} status='warning' title={`Lock out ${pluralize(policy.withoutPasskey?.count ?? 0, "member")}?`} confirmLabel='Require a passkey' onConfirm={() => apply(policy, true)}>
					{`${coverage(policy)} They can't open ${name} until they add a passkey on their account page.`}
				</ConfirmDialog>
			)}
		</Page>
	);
}

/** "3 of 12 members have no passkey yet: Ana, Ben and Cleo." */
function coverage(policy: SecurityPolicy) {
	const missing = policy.withoutPasskey;
	if (!missing || policy.members === undefined) return "";
	if (missing.count === 0) return "Every member has a passkey.";
	const more = missing.count - missing.names.length;

	return `${missing.count} of ${pluralize(policy.members, "member")} have no passkey yet: ${missing.names.join(", ")}${more > 0 ? ` and ${more} more` : ""}.`;
}
