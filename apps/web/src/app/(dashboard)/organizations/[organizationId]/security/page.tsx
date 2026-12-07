"use client";

import { use, useState } from "react";
import { Card, Description, Label, Switch } from "@heroui/react";
import { IconFingerprint } from "@tabler/icons-react";
import { Page } from "@components/ui/page-header";
import { ErrorState, LoadingState } from "@components/ui/page-state";
import { useDashboard } from "@components/shell/dashboard-context";
import { api } from "@lib/api-client";
import { useApiResource } from "@lib/use-api-resource";
import { RefreshHint } from "@components/ui/refresh-hint";
import { notify } from "@lib/feedback";

type SecurityPolicy = { version: number; requirePasskey: boolean };

export default function OrganizationSecurityPage({ params }: { params: Promise<{ organizationId: string }> }) {
	const { organizationId } = use(params);

	const { organizations, reload } = useDashboard();

	const organization = organizations.find((item) => item.id === organizationId);
	const name = organization?.name ?? "this organization";

	const resource = useApiResource<SecurityPolicy>("/organizations/" + organizationId + "/security");

	const [busy, setBusy] = useState(false);

	const policy = resource.data ?? null;
	const setPolicy = resource.mutate;

	/** Saves the switch at once; Undo stores the previous value against the new version. */
	async function apply(current: SecurityPolicy, requirePasskey: boolean, undoable = true) {
		setBusy(true);
		setPolicy({ ...current, requirePasskey });
		try {
			const next = await api<SecurityPolicy>("/organizations/" + organizationId + "/security", { method: "PUT", json: { version: current.version, requirePasskey } });
			setPolicy(next);
			await reload();
			if (undoable) notify.done(requirePasskey ? "Passkeys are now required" : "Passkeys are no longer required", { undo: () => void apply(next, !requirePasskey, false) });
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
					<Switch className='min-w-0 flex-1' isSelected={policy.requirePasskey} isDisabled={busy} onChange={(selected) => void apply(policy, selected)}>
						<Switch.Content className='w-full justify-between gap-4'>
							<Label className='text-left font-medium'>Require a passkey</Label>
							<Switch.Control className='shrink-0'>
								<Switch.Thumb />
							</Switch.Control>
						</Switch.Content>
						<Description className='mt-1 ps-0'>Members without a passkey can&apos;t open {name} until they add one.</Description>
					</Switch>
				</Card>
			)}
		</Page>
	);
}
