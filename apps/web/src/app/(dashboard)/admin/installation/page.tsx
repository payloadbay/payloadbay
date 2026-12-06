"use client";

import { oauthProviderNames, type OAuthProvider, type OAuthClient } from "@contracts/oauth";
import { useUnsavedChanges } from "@components/unsaved-changes";
import { installationPolicySettings, type InstallationPolicy } from "@contracts/installation";
import { useEffect, useState } from "react";
import { AlertDialog, Button, Chip, Table, Modal, TextField, Input, Label, Select, ListBox, NumberField, Description, FieldError } from "@heroui/react";
import { DialogFooter } from "@components/ui/dialog-form";
import { IconPlus, IconPencil, IconTrash, IconRefresh, IconHeartbeat, IconShieldLock, IconLogin, IconAdjustments } from "@tabler/icons-react";
import { useDashboard } from "@components/shell/dashboard-context";
import { Page } from "@components/ui/page-header";
import { PageSection } from "@components/ui/page-section";
import { EmptyState, ErrorState, LoadingState, NoAccessState } from "@components/ui/page-state";
import { api } from "@lib/api-client";
import { useFeedbackToast } from "@lib/feedback";
import type { ConfiguredInstallationSettings as InstallationSettings, InstallationHealth } from "@contracts/installation";

const isolationLabels: Record<string, string> = { runc: "Standard", runsc: "Hardened", kata: "Hardened" };
const observedLabels: Record<string, string> = { gvisor: "Confirmed from inside the script runner (gVisor)", none: "Not confirmed", unverified: "Set, but not checked from inside" };

const kilobytes = (bytes: number) => `${(bytes / 1024).toLocaleString(undefined, { maximumFractionDigits: 3 })} KB`;

const seconds = (milliseconds: number) =>
	new Intl.NumberFormat(undefined, {
		style: "unit",
		unit: "second",
		unitDisplay: "long",
		maximumFractionDigits: 3,
	}).format(milliseconds / 1000);

// Settings are stored in bytes and milliseconds; people edit them in KB and seconds.
type PolicyField = {
	key: keyof InstallationPolicy;
	label: string;
	min: number;
	max: number;
	unit: number;
	description?: string;
};

const policyGroups: { title: string; fields: PolicyField[] }[] = [
	{
		title: "Incoming requests",
		fields: [
			{
				key: "bodyLimit",
				label: "Maximum request size (KB)",
				min: 1,
				max: 1048576,
				unit: 1024,
			},
			{
				key: "headerLimit",
				label: "Maximum size of request details (KB)",
				min: 1,
				max: 16384,
				unit: 1024,
			},
		],
	},
	{
		title: "Time limits",
		fields: [
			{
				key: "ingressDeadlineMs",
				label: "Time to accept a request (seconds)",
				min: 100,
				max: 10000,
				unit: 1000,
			},
			{
				key: "processingDeadlineMs",
				label: "Time to process an event (seconds)",
				min: 100,
				max: 60000,
				unit: 1000,
			},
			{
				key: "httpTimeoutMs",
				label: "Time to wait for a reply (seconds)",
				min: 100,
				max: 30000,
				unit: 1000,
			},
		],
	},
	{
		title: "Delivery",
		fields: [
			{
				key: "maxAttempts",
				label: "Default delivery attempts",
				min: 1,
				max: 20,
				unit: 1,
				description: "Applies to new events only.",
			},
		],
	},
	{
		title: "History and sign-in",
		fields: [
			{
				key: "eventRetentionDays",
				label: "Keep completed events (days)",
				min: 0,
				max: 36500,
				unit: 1,
				description: "Enter 0 to keep events forever.",
			},
			{
				key: "otpRequestLimit",
				label: "Sign-in code requests per five minutes",
				min: 1,
				max: 100,
				unit: 1,
			},
		],
	},
];

function providerOptions(client?: Partial<OAuthClient>) {
	return {
		domain: client?.domain,
		region: client?.region,
		userPoolId: client?.userPoolId,
		tenantId: client?.tenantId,
		environment: client?.environment,
	};
}

export default function InstallationPage() {
	const { me } = useDashboard();

	const authorized = me.permissions.includes("settings.manage");

	const [policyDraft, setPolicyDraft] = useState<InstallationPolicy | null>(null);
	const [policyVersion, setPolicyVersion] = useState(0);
	const [confirmRetention, setConfirmRetention] = useState(false);
	const [policySaving, setPolicySaving] = useState(false);

	const [provider, setProvider] = useState<OAuthProvider>("google");
	const [clientId, setClientId] = useState("");
	const [clientSecret, setClientSecret] = useState("");
	const [options, setOptions] = useState<Partial<OAuthClient>>({});
	const [editing, setEditing] = useState(false);
	const [removing, setRemoving] = useState<OAuthProvider | null>(null);
	const [saving, setSaving] = useState(false);
	const [actionError, setActionError] = useState("");
	const [notice, setNotice] = useState("");

	useFeedbackToast(actionError, notice, { error: "Installation settings error", success: "Installation settings saved" });

	const [revision, setRevision] = useState(0);
	const [result, setResult] = useState<{ revision: number; settings: InstallationSettings; health: InstallationHealth } | null>(null);
	const [failure, setFailure] = useState<{ revision: number; message: string } | null>(null);

	const data = authorized && result?.revision === revision ? result : null;
	const error = failure?.revision === revision ? failure.message : "";

	useEffect(() => {
		if (!authorized) return;
		let active = true;
		Promise.all([api<InstallationSettings>("/installation/settings"), api<InstallationHealth>("/health")])
			.then(([settings, health]) => {
				if (active) setResult({ revision, settings, health });
			})
			.catch((cause) => {
				if (active) setFailure({ revision, message: cause instanceof Error ? cause.message : "Installation status could not be loaded" });
			});

		return () => {
			active = false;
		};
	}, [authorized, revision]);

	const policyChanged = Boolean(policyDraft && data && Object.entries(policyDraft).some(([key, value]) => value !== data.settings.configuration.settings[key as keyof InstallationPolicy]));

	const { dialog: unsavedDialog } = useUnsavedChanges(policyChanged);

	async function savePolicy() {
		if (!data || !policyDraft) return;
		const valid = installationPolicySettings.safeParse(policyDraft);
		if (!valid.success) {
			setActionError("Enter valid values for each setting.");

			return;
		}

		const previous = data.settings.eventRetentionDays;
		if (!confirmRetention && policyDraft.eventRetentionDays > 0 && (previous === 0 || policyDraft.eventRetentionDays < previous)) {
			setConfirmRetention(true);

			return;
		}

		setPolicySaving(true);
		setActionError("");
		setNotice("");
		try {
			await api("/installation/settings", { method: "PUT", json: { version: policyVersion, settings: valid.data } });
			setPolicyDraft(null);
			setConfirmRetention(false);
			setRevision((value) => value + 1);
			setNotice("Installation settings saved.");
		} catch (cause) {
			setActionError(cause instanceof Error ? cause.message : "Could not save installation settings");
		} finally {
			setPolicySaving(false);
		}
	}

	async function saveProvider(remove = false) {
		if (!data) return;
		setSaving(true);
		setActionError("");
		setNotice("");
		try {
			const oauth: Record<string, OAuthClient> = Object.fromEntries(Object.entries(data.settings.configuration.settings.oauth).map(([name, value]) => [name, { clientId: value!.clientId, ...providerOptions(value) }]));
			if (remove && removing) delete oauth[removing];
			else oauth[provider] = { ...options, clientId, ...(clientSecret ? { clientSecret } : {}) };
			await api("/installation/settings", { method: "PUT", json: { version: data.settings.configuration.version, settings: { oauth } } });
			setEditing(false);
			setRemoving(null);
			setClientSecret("");
			setRevision((value) => value + 1);
			setNotice(remove ? "Sign-in provider removed." : "Sign-in provider saved.");
		} catch (cause) {
			setActionError(cause instanceof Error ? cause.message : "Could not save the sign-in provider");
		} finally {
			setSaving(false);
		}
	}

	if (!authorized)
		return (
			<Page title='Installation'>
				<NoAccessState title='Installation access is restricted' description='You need permission to manage installation settings to see this page.' />
			</Page>
		);

	const services = data
		? [
				{
					id: "database",
					name: "Database",
					label: "Available",
					color: "success" as const,
				},
				{
					id: "executor",
					name: "Script execution",
					label: data.health.executor.state === "ready" ? "Ready" : data.health.executor.state === "not_ready" ? "Not working" : data.health.executor.state === "degraded" ? "Needs attention" : data.health.executor.state === "disabled" ? "Turned off" : "Unavailable",
					color: data.health.executor.state === "ready" ? ("success" as const) : data.health.executor.state === "disabled" ? ("default" as const) : ("warning" as const),
				},
				{
					id: "worker",
					name: "Background delivery",
					label: data.health.worker === "recent" ? "Active" : "No recent activity",
					color: data.health.worker === "recent" ? ("success" as const) : ("warning" as const),
				},
				{
					id: "smtp",
					name: "Email delivery",
					label: data.health.smtp === "ready" ? "Working" : "Not working",
					color: data.health.smtp === "ready" ? ("success" as const) : ("warning" as const),
				},
			]
		: [];

	return (
		<Page
			title='Installation'
			description='Check the status and settings of this installation. Credentials stay private.'
			actions={
				<Button variant='secondary' onPress={() => setRevision((value) => value + 1)}>
					<IconRefresh aria-hidden='true' size={18} />
					Refresh
				</Button>
			}
		>
			{error ? (
				<ErrorState title='Installation status is unavailable.' description={error} onRetry={() => setRevision((value) => value + 1)} />
			) : !data ? (
				<LoadingState label='Loading installation' />
			) : (
				<>
					<PageSection card icon={<IconHeartbeat size={20} />} title='Service health' description={`Last checked ${new Date(data.health.checkedAt).toLocaleString()}. A working status does not guarantee that every delivery will succeed.`}>
						<Table>
							<Table.ScrollContainer>
								<Table.Content aria-label='Service health' className='w-full min-w-80'>
									<Table.Header>
										<Table.Column isRowHeader>Service</Table.Column>
										<Table.Column>Status</Table.Column>
									</Table.Header>
									<Table.Body>
										{services.map((service) => (
											<Table.Row id={service.id} key={service.id}>
												<Table.Cell>{service.name}</Table.Cell>
												<Table.Cell>
													<Chip color={service.color} size='sm' variant='soft'>
														{service.label}
													</Chip>
												</Table.Cell>
											</Table.Row>
										))}
									</Table.Body>
								</Table.Content>
							</Table.ScrollContainer>
						</Table>
					</PageSection>
					{unsavedDialog}
					<Modal.Backdrop
						isOpen={policyDraft !== null}
						onOpenChange={(open) => {
							if (!open && !policySaving) {
								setPolicyDraft(null);
								setConfirmRetention(false);
							}
						}}
					>
						<Modal.Container placement='center'>
							<Modal.Dialog aria-label={confirmRetention ? "Delete old event history?" : "Edit installation settings"} className='sm:max-w-2xl'>
								<Modal.CloseTrigger />
								<Modal.Header>
									<Modal.Heading>{confirmRetention ? "Delete old event history?" : "Edit installation settings"}</Modal.Heading>
								</Modal.Header>
								<Modal.Body className='flex flex-col gap-6'>
									{policyDraft &&
										(confirmRetention ? (
											<p>Completed events older than {policyDraft.eventRetentionDays} days will be permanently deleted. Deliveries that are still waiting are kept. Deleted events cannot be recovered.</p>
										) : (
											<>
												<Select variant='secondary' aria-label='Registration policy' value={policyDraft.registrationPolicy} onChange={(key) => setPolicyDraft((old) => old && { ...old, registrationPolicy: String(key) as InstallationPolicy["registrationPolicy"] })}>
													<Label>Registration</Label>
													<Select.Trigger>
														<Select.Value />
														<Select.Indicator />
													</Select.Trigger>
													<Select.Popover>
														<ListBox>
															<ListBox.Item id='invite_only' textValue='Invitation only'>
																Invitation only
																<ListBox.ItemIndicator />
															</ListBox.Item>
															<ListBox.Item id='organization' textValue='Open sign-up'>
																Open sign-up
																<ListBox.ItemIndicator />
															</ListBox.Item>
														</ListBox>
													</Select.Popover>
													<Description>Open sign-up lets anyone with a verified email create their own organization.</Description>
												</Select>
												{policyGroups.map((group) => (
													<section key={group.title} className='flex flex-col gap-3'>
														<h3 className='font-semibold'>{group.title}</h3>
														<div className='grid gap-4 sm:grid-cols-2'>
															{group.fields.map(({ key, label, min, max, unit, description }) => (
																<NumberField key={key} variant='secondary' isRequired value={(policyDraft[key] as number) / unit} minValue={min / unit} maxValue={max / unit} formatOptions={{ maximumFractionDigits: 3 }} onChange={(value) => setPolicyDraft((old) => old && { ...old, [key]: Number.isNaN(value) ? value : Math.round(value * unit) })}>
																	<Label>{label}</Label>
																	<NumberField.Group>
																		<NumberField.DecrementButton />
																		<NumberField.Input />
																		<NumberField.IncrementButton />
																	</NumberField.Group>
																	{description && <Description>{description}</Description>}
																	<FieldError />
																</NumberField>
															))}
														</div>
													</section>
												))}
											</>
										))}
								</Modal.Body>
								<DialogFooter
									busy={policySaving}
									isDisabled={!policyChanged}
									variant={confirmRetention ? "danger" : "primary"}
									cancelLabel={confirmRetention ? "Back to settings" : "Cancel"}
									submitLabel={confirmRetention ? "Save and delete old events" : "Save settings"}
									onCancel={() => {
										if (confirmRetention) setConfirmRetention(false);
										else setPolicyDraft(null);
									}}
									onSubmit={() => void savePolicy()}
								/>
							</Modal.Dialog>
						</Modal.Container>
					</Modal.Backdrop>
					<PageSection card icon={<IconShieldLock size={20} />} title='Script execution' description='How strongly your scripts are kept apart from the rest of the system.'>
						<dl className='grid gap-4 sm:grid-cols-2'>
							<div>
								<dt className='text-muted'>Protection level</dt>
								<dd>{isolationLabels[data.settings.executorMode] ?? "Standard"}</dd>
							</div>
							{data.health.executor.observedRuntime ? (
								<div>
									<dt className='text-muted'>Runtime check</dt>
									<dd>{observedLabels[data.health.executor.observedRuntime] ?? "Not confirmed"}</dd>
								</div>
							) : null}
						</dl>
					</PageSection>

					<PageSection
						card
						icon={<IconLogin size={20} />}
						title='Sign-in providers'
						description='Email-code sign-in stays available.'
						actions={
							<Button
								variant='secondary'
								onPress={() => {
									setProvider("google");
									setOptions({});
									setClientId("");
									setClientSecret("");
									setEditing(true);
								}}
							>
								<IconPlus size={16} />
								Add provider
							</Button>
						}
					>
						{Object.keys(data.settings.configuration.settings.oauth).length === 0 ? (
							<EmptyState bare title='No sign-in providers added.' description='Add a provider to let people sign in with an existing account.' />
						) : (
							<Table>
								<Table.ScrollContainer>
									<Table.Content aria-label='Sign-in providers'>
										<Table.Header>
											<Table.Column isRowHeader>Provider</Table.Column>
											<Table.Column>Client ID</Table.Column>
											<Table.Column className='text-right'>Actions</Table.Column>
										</Table.Header>
										<Table.Body>
											{Object.entries(data.settings.configuration.settings.oauth).map(([name, value]) => (
												<Table.Row key={name} id={name}>
													<Table.Cell>{oauthProviderNames[name as OAuthProvider]}</Table.Cell>
													<Table.Cell className='max-w-64 truncate'>{value?.clientId}</Table.Cell>
													<Table.Cell>
														<div className='flex justify-end gap-2'>
															<Button
																isIconOnly
																variant='ghost'
																aria-label={"Edit " + name}
																onPress={() => {
																	setProvider(name as OAuthProvider);
																	setOptions(providerOptions(value));
																	setClientId(value?.clientId ?? "");
																	setClientSecret("");
																	setEditing(true);
																}}
															>
																<IconPencil size={16} />
															</Button>
															<Button isIconOnly variant='danger-soft' aria-label={"Remove " + name} onPress={() => setRemoving(name as OAuthProvider)}>
																<IconTrash size={16} />
															</Button>
														</div>
													</Table.Cell>
												</Table.Row>
											))}
										</Table.Body>
									</Table.Content>
								</Table.ScrollContainer>
							</Table>
						)}
					</PageSection>
					<Modal.Backdrop
						isOpen={editing}
						onOpenChange={(open) => {
							if (!saving) {
								setEditing(open);
								if (!open) setClientSecret("");
							}
						}}
					>
						<Modal.Container placement='center'>
							<Modal.Dialog className='sm:max-w-lg'>
								<Modal.CloseTrigger />
								<Modal.Header>
									<Modal.Heading>Sign-in provider</Modal.Heading>
								</Modal.Header>
								<Modal.Body className='flex flex-col gap-4'>
									<Select
										variant='secondary'
										aria-label='Provider'
										value={provider}
										onChange={(key) => {
											const name = String(key) as OAuthProvider;
											setProvider(name);
											setOptions(providerOptions(data.settings.configuration.settings.oauth[name]));
											setClientId(data.settings.configuration.settings.oauth[name]?.clientId ?? "");
											setClientSecret("");
										}}
									>
										<Label>Provider</Label>
										<Select.Trigger>
											<Select.Value />
											<Select.Indicator />
										</Select.Trigger>
										<Select.Popover>
											<ListBox>
												{Object.entries(oauthProviderNames).map(([id, name]) => (
													<ListBox.Item key={id} id={id} textValue={name}>
														{name}
														<ListBox.ItemIndicator />
													</ListBox.Item>
												))}
											</ListBox>
										</Select.Popover>
									</Select>
									<TextField value={clientId} onChange={setClientId} isRequired>
										<Label>{provider === "tiktok" ? "Client key" : "Client ID"}</Label>
										<Input variant='secondary' />
									</TextField>
									{(provider === "cognito"
										? [
												["domain", "Cognito domain"],
												["region", "AWS region"],
												["userPoolId", "User pool ID"],
											]
										: provider === "microsoft"
											? [["tenantId", "Tenant ID"]]
											: []
									).map(([key, label]) => (
										<TextField key={key} value={String(options[key as keyof OAuthClient] ?? "")} onChange={(value) => setOptions((old) => ({ ...old, [key]: value || undefined }))} isRequired={provider === "cognito"}>
											<Label>{label}</Label>
											<Input variant='secondary' />
										</TextField>
									))}
									{(provider === "paypal" || provider === "salesforce") && (
										<Select variant='secondary' aria-label='Environment' value={options.environment ?? (provider === "paypal" ? "sandbox" : "production")} onChange={(key) => setOptions((old) => ({ ...old, environment: String(key) as OAuthClient["environment"] }))}>
											<Label>Environment</Label>
											<Select.Trigger>
												<Select.Value />
												<Select.Indicator />
											</Select.Trigger>
											<Select.Popover>
												<ListBox>
													{["sandbox", provider === "paypal" ? "live" : "production"].map((name) => (
														<ListBox.Item key={name} id={name}>
															{name === "sandbox" ? "Sandbox" : name === "live" ? "Live" : "Production"}
															<ListBox.ItemIndicator />
														</ListBox.Item>
													))}
												</ListBox>
											</Select.Popover>
										</Select>
									)}
									<TextField value={clientSecret} onChange={setClientSecret}>
										<Label>Client secret</Label>
										<Input type='password' variant='secondary' autoComplete='new-password' placeholder={data.settings.configuration.settings.oauth[provider]?.secretConfigured ? "Leave blank to keep the saved secret" : "Enter the application secret"} />
									</TextField>
									<div>
										<Label>Redirect address</Label>
										<code className='bg-field block overflow-x-auto rounded-lg p-3'>
											{typeof window === "undefined" ? "" : window.location.origin}/api/auth/callback/{provider}
										</code>
										<p className='text-muted mt-1 text-sm'>Add this address to the provider&apos;s application settings.</p>
									</div>
								</Modal.Body>
								<DialogFooter busy={saving} isDisabled={!clientId.trim()} submitLabel='Save provider' onSubmit={() => void saveProvider()} />
							</Modal.Dialog>
						</Modal.Container>
					</Modal.Backdrop>
					<AlertDialog
						isOpen={removing !== null}
						onOpenChange={(open) => {
							if (!open && !saving) setRemoving(null);
						}}
					>
						<AlertDialog.Backdrop isKeyboardDismissDisabled={false}>
							<AlertDialog.Container size='sm'>
								<AlertDialog.Dialog>
									<AlertDialog.Header>
										<AlertDialog.Icon status='danger' />
										<AlertDialog.Heading>Remove sign-in provider?</AlertDialog.Heading>
									</AlertDialog.Header>
									<AlertDialog.Body>Email-code and passkey sign-in remain available.</AlertDialog.Body>
									<AlertDialog.Footer>
										<Button variant='secondary' slot='close'>
											Cancel
										</Button>
										<Button variant='danger' isPending={saving} onPress={() => void saveProvider(true)}>
											Remove provider
										</Button>
									</AlertDialog.Footer>
								</AlertDialog.Dialog>
							</AlertDialog.Container>
						</AlertDialog.Backdrop>
					</AlertDialog>
					<PageSection
						card
						icon={<IconAdjustments size={20} />}
						title='Configuration'
						description='Settings apply to all workspaces and projects.'
						actions={
							<Button
								variant='secondary'
								onPress={() => {
									if (data) {
										setPolicyVersion(data.settings.configuration.version);
										setPolicyDraft(installationPolicySettings.parse(Object.fromEntries(Object.keys(installationPolicySettings.shape).map((key) => [key, data.settings.configuration.settings[key as keyof InstallationPolicy]]))));
										setConfirmRetention(false);
									}
								}}
							>
								<IconPencil size={16} />
								Edit settings
							</Button>
						}
					>
						<dl className='grid gap-4 sm:grid-cols-2'>
							<div>
								<dt className='text-muted'>Email delivery</dt>
								<dd>{data.settings.smtpConfigured ? "Set up" : "Not set up"}</dd>
							</div>
							<div>
								<dt className='text-muted'>Keep completed events</dt>
								<dd>{data.settings.eventRetentionDays === 0 ? "Forever" : `${data.settings.eventRetentionDays.toLocaleString()} days`}</dd>
							</div>
							<div>
								<dt className='text-muted'>Registration</dt>
								<dd>{data.settings.registrationPolicy === "invite_only" ? "Invitation only" : "Open sign-up"}</dd>
							</div>

							<div>
								<dt className='text-muted'>Maximum request size</dt>
								<dd>{kilobytes(data.settings.limits.body)}</dd>
							</div>
							<div>
								<dt className='text-muted'>Maximum size of request details</dt>
								<dd>{kilobytes(data.settings.limits.headers)}</dd>
							</div>
							<div>
								<dt className='text-muted'>Time to accept a request</dt>
								<dd>{seconds(data.settings.deadlines.ingressMs)}</dd>
							</div>
							<div>
								<dt className='text-muted'>Time to process an event</dt>
								<dd>{seconds(data.settings.deadlines.processingMs)}</dd>
							</div>
							<div>
								<dt className='text-muted'>Time to wait for a reply</dt>
								<dd>{seconds(data.settings.deadlines.httpMs)}</dd>
							</div>
							<div>
								<dt className='text-muted'>Default delivery attempts</dt>
								<dd>{data.settings.configuration.settings.maxAttempts}</dd>
							</div>
							<div>
								<dt className='text-muted'>Sign-in code requests per five minutes</dt>
								<dd>{data.settings.configuration.settings.otpRequestLimit}</dd>
							</div>
						</dl>
					</PageSection>
				</>
			)}
		</Page>
	);
}
