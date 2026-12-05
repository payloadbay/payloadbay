"use client";

import Link from "next/link";
import { Page } from "@components/ui/page-header";
import { PageSection } from "@components/ui/page-section";
import { IconKey } from "@tabler/icons-react";
import { use, useEffect, useState } from "react";
import { Button, Switch, Label, Description } from "@heroui/react";
import { api } from "@lib/api-client";
import { useFeedbackToast } from "@lib/feedback";
import { ErrorState, LoadingState } from "@components/ui/page-state";
import { useUnsavedChanges } from "@components/unsaved-changes";
import { useDashboard } from "@components/shell/dashboard-context";

export default function OrganizationSecurityPage({ params }: { params: Promise<{ organizationId: string }> }) {
	const { organizationId } = use(params);

	const { reload } = useDashboard();

	const [retry, setRetry] = useState(0);
	const [policy, setPolicy] = useState<{ version: number; requirePasskey: boolean } | null>(null);
	const [enabled, setEnabled] = useState(false);
	const [error, setError] = useState("");
	const [notice, setNotice] = useState("");
	const [busy, setBusy] = useState(false);

	const { dialog: unsavedDialog } = useUnsavedChanges(Boolean(policy && enabled !== policy.requirePasskey));

	// A failed first load is explained inline with a retry; the toast covers a failed save.
	useFeedbackToast(policy ? error : "", notice, { error: "Security settings error", success: "Security settings saved" });

	useEffect(() => {
		let active = true;
		api<{ version: number; requirePasskey: boolean }>("/organizations/" + organizationId + "/security").then(
			(value) => {
				if (active) {
					setPolicy(value);
					setEnabled(value.requirePasskey);
				}
			},
			(cause) => {
				if (active) setError(cause.message);
			},
		);

		return () => {
			active = false;
		};
	}, [organizationId, retry]);

	async function save() {
		if (!policy) return;
		setBusy(true);
		setError("");
		setNotice("");
		try {
			const next = await api<{ version: number; requirePasskey: boolean }>("/organizations/" + organizationId + "/security", { method: "PUT", json: { version: policy.version, requirePasskey: enabled } });
			setPolicy(next);
			await reload();
			setNotice("Organization security policy saved.");
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : "Could not save policy");
		} finally {
			setBusy(false);
		}
	}

	return (
		<Page title='Organization security' description='Sign-in requirements for members of this organization.'>
			{unsavedDialog}
			{!policy ? (
				error ? (
					<ErrorState
						title='Security settings are unavailable.'
						description={error}
						retryLabel='Retry security settings'
						onRetry={() => {
							setError("");
							setRetry((value) => value + 1);
						}}
					/>
				) : (
					<LoadingState label='Loading security policy' />
				)
			) : (
				<PageSection
					card
					className='max-w-2xl'
					icon={<IconKey size={20} />}
					title='Passkeys'
					description='Set passkey requirements for members of this organization.'
					footer={
						<Button className='w-full sm:w-auto' isPending={busy} isDisabled={busy || enabled === policy.requirePasskey} onPress={() => void save()}>
							Save security policy
						</Button>
					}
				>
					<Switch className='w-full' isSelected={enabled} onChange={setEnabled} isDisabled={busy}>
						<Switch.Content className='w-full justify-between gap-4'>
							<Label className='text-left'>Require a registered passkey</Label>
							<Switch.Control className='shrink-0'>
								<Switch.Thumb />
							</Switch.Control>
						</Switch.Content>
						<Description className='mt-1 ps-0'>Members need a passkey on their account to access this organization.</Description>
					</Switch>
					<p className='text-muted mt-4 text-sm'>Email-code sign-in stays available. Members only need to register a passkey.</p>
					<Link href='/account' className='button button--secondary button--sm mt-3'>
						Manage your passkeys
					</Link>
				</PageSection>
			)}
		</Page>
	);
}
