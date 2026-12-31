"use client";

import { APP_LOCALE, formatDate, formatNumber, pluralize } from "@lib/format";

import { oauthProviderNames, type OAuthProvider, type OAuthClient } from "@contracts/oauth";
import { editionNames, type LicenseState } from "@contracts/editions";
import { useUnsavedChanges } from "@components/unsaved-changes";
import { installationPolicySettings, type InstallationPolicy } from "@contracts/installation";
import { useEffect, useState, type ReactNode } from "react";
import { Button, Card, Chip, Link, Modal, TextField, Input, Label, Select, ListBox, NumberField, Description, FieldError } from "@heroui/react";
import { PlainInput, PlainTextArea, plainFieldProps } from "@components/ui/plain-input";
import { IconAdjustments, IconCode, IconDatabase, IconHeartbeat, IconKey, IconLogin, IconMail, IconPencil, IconPlus, IconSend, IconShieldLock } from "@tabler/icons-react";
import { useDashboard } from "@components/shell/dashboard-context";
import { DialogFooter } from "@components/ui/dialog-form";
import { Page } from "@components/ui/page-header";
import { ErrorState, LoadingState, NoAccessState } from "@components/ui/page-state";
import { BentoGrid } from "@components/ui/bento-grid";
import { StatusChip } from "@components/ui/status-chip";
import { RelativeTime } from "@components/ui/relative-time";
import { CopyableValue } from "@components/ui/copyable-value";
import { ResourceTable } from "@components/ui/resource-table";
import { RowMenu } from "@components/ui/row-menu";
import { ConfirmDialog } from "@components/ui/confirm-dialog";
import { api } from "@lib/api-client";
import { useApiResource } from "@lib/use-api-resource";
import { RefreshHint } from "@components/ui/refresh-hint";
import { notify } from "@lib/feedback";
import { cn } from "@lib/cn";
import type { ConfiguredInstallationSettings as InstallationSettings, InstallationHealth } from "@contracts/installation";

/** How often the service health is checked again while the page is open. */
const HEALTH_INTERVAL_MS = 30_000;

/** Technical background on script protection lives in the deployment docs, not in the UI. */
const PROTECTION_DOCS_URL = "https://github.com/payloadbay/payloadbay/blob/master/docs/deployment/executor.md";

const kilobytes = (bytes: number) => `${formatNumber(bytes / 1024)} KB`;

const seconds = (milliseconds: number) =>
	new Intl.NumberFormat(APP_LOCALE, {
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
				label: "Sign-in code requests per 5 minutes",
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

/** A card with an icon title row and optional meta or action; stretches to the row height in a `BentoGrid`. */
type InfoCardProps = {
	title: string;
	icon: ReactNode;
	meta?: ReactNode;
	action?: ReactNode;
	children: ReactNode;
	className?: string;
};

function InfoCard({ title, icon, meta, action, children, className }: InfoCardProps) {
	return (
		<Card className={cn("min-w-0 gap-4 p-5", className)}>
			<div className='flex min-w-0 flex-wrap items-center justify-between gap-2'>
				<h2 className='flex min-w-0 items-center gap-2 text-sm font-medium [&>svg]:size-4 [&>svg]:shrink-0'>
					{icon}
					<span className='truncate'>{title}</span>
				</h2>
				{meta && <span className='text-muted text-sm'>{meta}</span>}
				{action}
			</div>
			{children}
		</Card>
	);
}

/** A setting row: its name, an optional detail line and a trailing value or control. */
type SettingRowProps = {
	label: string;
	detail?: ReactNode;
	trailing?: ReactNode;
};

function SettingRow({ label, detail, trailing }: SettingRowProps) {
	return (
		<div className='flex min-h-13 min-w-0 items-center justify-between gap-3 py-2'>
			<div className='flex min-w-0 flex-col'>
				<span className='truncate text-sm font-medium'>{label}</span>
				{detail && <span className='text-muted truncate text-xs'>{detail}</span>}
			</div>
			{trailing}
		</div>
	);
}

const EDITIONS_DOCS_URL = "https://github.com/payloadbay/payloadbay/blob/master/docs/editions.md";

/** The last valid day as written in the license, whatever the time zone of the browser. */
const licenseDay = (expiresAt: string) => formatDate(expiresAt.slice(0, 10) + "T12:00:00");

/** What the license is good for right now, and whether someone has to do something. */
function licenseDetail(license: LicenseState["license"]) {
	if (!license) return { text: "No license. All events, routes and projects are included.", warning: false };
	const name = editionNames[license.edition];
	if (license.online) {
		const { checkedAt, worksUntil, ended } = license.online;
		if (ended) return { text: `The ${name} license has ended. Existing access stays.`, warning: true };
		if (license.expired) return { text: `The ${name} license couldn't be confirmed since ${formatDate(checkedAt)}. It comes back once this server can reach licenses.payloadbay.dev. Existing access stays.`, warning: true };
		// Checked every hour, so a gap of a whole day means that this server can't get through.
		if (Date.now() - Date.parse(checkedAt) > 86_400_000) return { text: `The license couldn't be confirmed since ${formatDate(checkedAt)}. It works until ${formatDate(worksUntil)}. Make sure this server can reach licenses.payloadbay.dev.`, warning: true };

		return { text: `${license.edition === "registered" ? "Free registration" : "Active while the subscription is paid"}. Last confirmed ${formatDate(checkedAt)}.`, warning: false };
	}

	const day = license.expiresAt ? licenseDay(license.expiresAt) : "";

	return license.expired ? { text: `The ${name} license for ${license.holder} expired on ${day}. Existing access stays.`, warning: true } : { text: `Licensed to ${license.holder} until ${day}`, warning: false };
}

/** The active edition and its license. Everyone with access to this page sees it; only instance owners can change it. */
function LicenseCard() {
	const { me, reload } = useDashboard();

	const resource = useApiResource<LicenseState>("/installation/license");

	const [entering, setEntering] = useState(false);
	const [removing, setRemoving] = useState(false);
	const [key, setKey] = useState("");
	const [keyError, setKeyError] = useState("");
	const [saving, setSaving] = useState(false);

	const state = resource.data;
	const license = state?.license;
	const canChange = me.permissions.includes("ownership.transfer");

	function close() {
		if (saving) return;
		setEntering(false);
		setKey("");
		setKeyError("");
	}

	async function activate() {
		if (!key.trim()) {
			setKeyError("Enter a license key.");

			return;
		}

		setSaving(true);
		try {
			const next = await api<LicenseState>("/installation/license", { method: "PUT", json: { key } });
			resource.mutate(next);
			setEntering(false);
			setKey("");
			notify.done(`${editionNames[next.edition]} is active`);
			await reload();
		} catch (cause) {
			setKeyError(cause instanceof Error ? cause.message : "The license could not be activated. Try again.");
		} finally {
			setSaving(false);
		}
	}

	async function remove() {
		try {
			resource.mutate(await api<LicenseState>("/installation/license", { method: "DELETE" }));
			await reload();
		} catch (cause) {
			notify.failed("Couldn't remove the license", { description: cause instanceof Error ? cause.message : undefined });
			throw cause;
		}
	}

	const detail = licenseDetail(license ?? null);

	return (
		<InfoCard
			title='License'
			icon={<IconKey aria-hidden='true' />}
			className={detail.warning ? "border-warning border" : undefined}
			action={
				state &&
				canChange && (
					<div className='flex items-center gap-1'>
						<Button size='sm' variant='secondary' onPress={() => setEntering(true)}>
							{license ? "Replace license" : "Enter license"}
						</Button>
						{license && (
							<RowMenu
								label='License actions'
								items={[
									{
										id: "remove",
										label: "Remove license",
										danger: true,
										onAction: () => setRemoving(true),
									},
								]}
							/>
						)}
					</div>
				)
			}
		>
			{state ? (
				<div className='flex min-w-0 flex-col gap-1'>
					<span className='text-xl font-semibold'>{editionNames[state.edition]}</span>
					<span className={cn("text-sm wrap-anywhere", detail.warning ? "text-warning" : "text-muted")}>{detail.text}</span>
					<Link href={EDITIONS_DOCS_URL} target='_blank' rel='noreferrer' className='mt-1 self-start text-sm'>
						Compare editions
						<Link.Icon />
					</Link>
				</div>
			) : resource.error ? (
				<ErrorState title='The license could not be loaded.' description={resource.error.message} onRetry={() => void resource.refresh()} />
			) : (
				<LoadingState label='Loading license' />
			)}

			<Modal.Backdrop isOpen={entering} onOpenChange={(open) => !open && close()}>
				<Modal.Container placement='auto'>
					<Modal.Dialog className='w-full sm:max-w-lg'>
						<Modal.CloseTrigger />
						<Modal.Header>
							<Modal.Heading>{license ? "Replace license" : "Enter license"}</Modal.Heading>
						</Modal.Header>
						<Modal.Body>
							<TextField value={key} isInvalid={Boolean(keyError)} isDisabled={saving} onChange={(value) => (setKey(value), setKeyError(""))}>
								<Label>License key</Label>
								<PlainTextArea mono variant='secondary' rows={5} />
								{keyError ? <FieldError>{keyError}</FieldError> : <Description>Paste the whole key you received.</Description>}
							</TextField>
						</Modal.Body>
						<DialogFooter busy={saving} submitLabel='Activate' onCancel={close} onSubmit={() => void activate()} />
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>

			<ConfirmDialog isOpen={removing} onClose={() => setRemoving(false)} title='Remove the license?' confirmLabel='Remove license' onConfirm={remove}>
				Everyone keeps their access and events keep flowing. Giving new roles and viewing the audit log stop until you enter a license again.
			</ConfirmDialog>
		</InfoCard>
	);
}

/** One group of limits on a tinted tile, as grouped in the edit dialog. */
type LimitGroupProps = {
	title: string;
	values: { label: string; value: string }[];
};

function LimitGroup({ title, values }: LimitGroupProps) {
	return (
		<section className='bg-surface-secondary flex min-w-0 flex-col gap-3 rounded-2xl p-3.5'>
			<h3 className='text-muted text-sm font-semibold'>{title}</h3>
			{values.map(({ label, value }) => (
				<div key={label} className='flex min-w-0 flex-col'>
					<span className='text-muted text-sm'>{label}</span>
					<span className='truncate font-medium tabular-nums'>{value}</span>
				</div>
			))}
		</section>
	);
}

type Protection = {
	level: "Standard" | "Hardened";
	detail: string;
	confirmed: boolean;
};

/** Describes the script protection level in user terms; the runtime details are in the deployment docs. */
function scriptProtection(health: InstallationHealth): Protection {
	const { isolation, observedRuntime, state } = health.executor;

	if (isolation === "hardened") {
		if (observedRuntime === "gvisor") return { level: "Hardened", detail: "Confirmed by a live check", confirmed: true };
		if (observedRuntime === "none") return { level: "Hardened", detail: "Turned on, but not in effect", confirmed: false };
		if (observedRuntime === "unverified") return { level: "Hardened", detail: "Turned on, can't be confirmed automatically", confirmed: false };

		return { level: "Hardened", detail: "Turned on, not checked yet", confirmed: false };
	}

	if (isolation === "degraded") return { level: "Standard", detail: "Scripts are paused until hardened protection is set up", confirmed: false };
	if (isolation === "not_applicable" || state === "disabled") return { level: "Standard", detail: "Scripts are turned off", confirmed: true };

	return { level: "Standard", detail: "Hardened protection is off", confirmed: true };
}

type Service = {
	id: string;
	name: string;
	icon: ReactNode;
	status: string;
	detail: string;
};

function serviceTiles(health: InstallationHealth, smtpConfigured: boolean): Service[] {
	const executorDetails: Record<InstallationHealth["executor"]["state"], string> = {
		ready: "Scripts can run",
		degraded: "Scripts run, but need a look",
		not_ready: "Scripts can't run right now",
		unavailable: "The script runner can't be reached",
		disabled: "Turned off for this installation",
	};

	return [
		{
			id: "database",
			name: "Database",
			icon: <IconDatabase />,
			status: "ready",
			detail: "Connected",
		},
		{
			id: "executor",
			name: "Script execution",
			icon: <IconCode />,
			status: health.executor.state,
			detail: executorDetails[health.executor.state],
		},
		{
			id: "worker",
			name: "Background delivery",
			icon: <IconSend />,
			status: health.worker === "recent" ? "ready" : "degraded",
			detail: health.worker === "recent" ? "Ran recently" : "No recent activity",
		},
		{
			id: "smtp",
			name: "Email delivery",
			icon: <IconMail />,
			status: health.smtp === "ready" ? "ready" : smtpConfigured ? "not_ready" : "disabled",
			detail: health.smtp === "ready" ? "Set up" : smtpConfigured ? "Email can't be sent right now" : "Not set up",
		},
	];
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
	const [clientIdError, setClientIdError] = useState("");
	const [clientSecret, setClientSecret] = useState("");
	const [options, setOptions] = useState<Partial<OAuthClient>>({});
	const [editing, setEditing] = useState<"new" | "edit" | null>(null);
	const [removing, setRemoving] = useState<OAuthProvider | null>(null);
	const [saving, setSaving] = useState(false);
	const [registrationSaving, setRegistrationSaving] = useState(false);

	const settingsResource = useApiResource<InstallationSettings>(authorized ? "/installation/settings" : null);
	const healthResource = useApiResource<InstallationHealth>(authorized ? "/health" : null);

	const refreshSettings = settingsResource.refresh;
	const refreshHealth = healthResource.refresh;

	const data = settingsResource.data && healthResource.data ? { settings: settingsResource.data } : null;
	const health = healthResource.data;
	const loadError = (!settingsResource.data && settingsResource.error) || (!healthResource.data && healthResource.error) || null;
	const error = loadError ? loadError.message || "Installation status could not be loaded" : "";

	// Service health is checked again in the background; a failed check keeps the last result.
	useEffect(() => {
		if (!authorized) return;
		const timer = window.setInterval(() => {
			if (document.visibilityState === "visible") void refreshHealth();
		}, HEALTH_INTERVAL_MS);

		return () => window.clearInterval(timer);
	}, [authorized, refreshHealth]);

	function retry() {
		void refreshSettings();
		void refreshHealth();
	}

	const policyChanged = Boolean(policyDraft && data && Object.entries(policyDraft).some(([key, value]) => value !== data.settings.configuration.settings[key as keyof InstallationPolicy]));

	const { dialog: unsavedDialog } = useUnsavedChanges(policyChanged);

	async function savePolicy() {
		if (!data || !policyDraft) return;
		const valid = installationPolicySettings.safeParse(policyDraft);
		// The fields already show what is out of range, and Save stays off until they are fixed.
		if (!valid.success) return;

		const previous = data.settings.eventRetentionDays;
		if (!confirmRetention && policyDraft.eventRetentionDays > 0 && (previous === 0 || policyDraft.eventRetentionDays < previous)) {
			setConfirmRetention(true);

			return;
		}

		setPolicySaving(true);
		try {
			await api("/installation/settings", { method: "PUT", json: { version: policyVersion, settings: valid.data } });
			setPolicyDraft(null);
			setConfirmRetention(false);
			await refreshSettings();
		} catch (cause) {
			notify.failed("Couldn't save installation settings", { description: cause instanceof Error ? cause.message : undefined, retry: () => void savePolicy() });
		} finally {
			setPolicySaving(false);
		}
	}

	async function saveProvider(remove?: OAuthProvider) {
		if (!data) return;
		if (!remove && !clientId.trim()) {
			setClientIdError(provider === "tiktok" ? "Enter the client key." : "Enter the client ID.");

			return;
		}

		setSaving(true);
		try {
			const oauth: Record<string, OAuthClient> = Object.fromEntries(Object.entries(data.settings.configuration.settings.oauth).map(([name, value]) => [name, { clientId: value!.clientId, ...providerOptions(value) }]));
			if (remove) delete oauth[remove];
			else oauth[provider] = { ...options, clientId, ...(clientSecret ? { clientSecret } : {}) };
			await api("/installation/settings", { method: "PUT", json: { version: data.settings.configuration.version, settings: { oauth } } });
			setEditing(null);
			setRemoving(null);
			setClientSecret("");
			await refreshSettings();
		} catch (cause) {
			notify.failed(remove ? `Couldn't remove ${oauthProviderNames[remove]}` : "Couldn't save the sign-in provider", { description: cause instanceof Error ? cause.message : undefined });
			if (remove) throw cause;
		} finally {
			setSaving(false);
		}
	}

	async function saveRegistration(registrationPolicy: InstallationPolicy["registrationPolicy"]) {
		if (!data || registrationPolicy === data.settings.configuration.settings.registrationPolicy) return;

		const previous = data.settings.configuration.settings.registrationPolicy;
		setRegistrationSaving(true);
		try {
			await api("/installation/settings", { method: "PUT", json: { version: data.settings.configuration.version, settings: { registrationPolicy } } });
			await refreshSettings();
			notify.done(registrationPolicy === "organization" ? "Open sign-up is on" : "Sign-up is invitation only", {
				description: registrationPolicy === "organization" ? "Anyone who can reach this address can create an account and an organization." : "Only invited people can join.",
				undo: () => void saveRegistrationAgain(previous),
			});
		} catch (cause) {
			notify.failed("Couldn't change registration", { description: cause instanceof Error ? cause.message : undefined, retry: () => void saveRegistration(registrationPolicy) });
		} finally {
			setRegistrationSaving(false);
		}
	}

	/** Undo of a registration change: reads the latest version first, because the change itself bumped it. */
	async function saveRegistrationAgain(registrationPolicy: InstallationPolicy["registrationPolicy"]) {
		try {
			const latest = await api<InstallationSettings>("/installation/settings");
			await api("/installation/settings", { method: "PUT", json: { version: latest.configuration.version, settings: { registrationPolicy } } });
			await refreshSettings();
		} catch (cause) {
			notify.failed("Couldn't undo the registration change", { description: cause instanceof Error ? cause.message : undefined });
		}
	}

	function openProvider(name: OAuthProvider | null) {
		const value = name ? data?.settings.configuration.settings.oauth[name] : undefined;
		const configuredNames = Object.keys(data?.settings.configuration.settings.oauth ?? {});
		setProvider(name ?? (Object.keys(oauthProviderNames) as OAuthProvider[]).find((id) => !configuredNames.includes(id)) ?? "google");
		setOptions(providerOptions(value));
		setClientId(value?.clientId ?? "");
		setClientIdError("");
		setClientSecret("");
		setEditing(name ? "edit" : "new");
	}

	function editPolicy() {
		if (!data) return;
		setPolicyVersion(data.settings.configuration.version);
		setPolicyDraft(installationPolicySettings.parse(Object.fromEntries(Object.keys(installationPolicySettings.shape).map((key) => [key, data.settings.configuration.settings[key as keyof InstallationPolicy]]))));
		setConfirmRetention(false);
	}

	if (!authorized)
		return (
			<Page title='Installation'>
				<NoAccessState title='Installation access is restricted' />
			</Page>
		);

	const configured = data?.settings.configuration.settings;
	const providers = configured ? (Object.entries(configured.oauth) as [OAuthProvider, NonNullable<(typeof configured.oauth)[OAuthProvider]>][]) : [];
	const protection = health ? scriptProtection(health) : null;

	return (
		<Page
			title='Installation'
			meta={
				health && (
					<>
						<StatusChip domain='live' status='connected' dot />
						<RefreshHint isRefreshing={settingsResource.isRefreshing} />
					</>
				)
			}
		>
			{error ? (
				<ErrorState title='Installation status is unavailable.' description={error} onRetry={retry} />
			) : !data || !health || !configured || !protection ? (
				<LoadingState label='Loading installation' />
			) : (
				<BentoGrid>
					<BentoGrid.Item span={8}>
						<InfoCard
							title='Service health'
							icon={<IconHeartbeat aria-hidden='true' />}
							meta={
								<>
									Checked <RelativeTime value={health.checkedAt} />
								</>
							}
						>
							<ul aria-label='Service health' className='grid min-w-0 flex-1 gap-2.5 sm:grid-cols-2'>
								{serviceTiles(health, data.settings.smtpConfigured).map((service) => (
									<li key={service.id} className='bg-surface-secondary flex min-w-0 items-center gap-3 rounded-2xl px-3 py-3'>
										<span className='bg-surface text-muted flex size-9 shrink-0 items-center justify-center rounded-xl [&>svg]:size-5' aria-hidden='true'>
											{service.icon}
										</span>
										<div className='flex min-w-0 flex-1 flex-col'>
											<span className='truncate text-sm font-medium'>{service.name}</span>
											<span className='text-muted truncate text-xs'>{service.detail}</span>
										</div>
										<StatusChip domain='service' status={service.status} dot />
									</li>
								))}
							</ul>
						</InfoCard>
					</BentoGrid.Item>

					<BentoGrid.Item span={4}>
						<InfoCard title='Script protection' icon={<IconShieldLock aria-hidden='true' />} className={protection.confirmed ? undefined : "border-warning border"}>
							<div className='flex min-w-0 items-center gap-3'>
								<span className={cn("flex size-11 shrink-0 items-center justify-center rounded-2xl [&>svg]:size-5", protection.confirmed ? "bg-success-soft text-success" : "bg-warning-soft text-warning")} aria-hidden='true'>
									<IconShieldLock />
								</span>
								<div className='flex min-w-0 flex-col'>
									<span className='text-xl font-semibold'>{protection.level}</span>
									<span className={cn("text-sm", protection.confirmed ? "text-muted" : "text-warning")}>{protection.detail}</span>
								</div>
							</div>

							<div className='mt-auto flex min-w-0 flex-col gap-2'>
								<div role='img' aria-label={`Protection level: ${protection.level}`} className='bg-surface-secondary grid grid-cols-2 gap-1 rounded-xl p-1 text-center text-xs font-medium'>
									{["Standard", "Hardened"].map((level) => (
										<span key={level} className={cn("rounded-lg px-2 py-1.5", level === protection.level ? "bg-surface text-foreground shadow-sm" : "text-muted")}>
											{level}
										</span>
									))}
								</div>
								<Link href={PROTECTION_DOCS_URL} target='_blank' rel='noreferrer' className='text-sm'>
									How script protection works
									<Link.Icon />
								</Link>
							</div>
						</InfoCard>
					</BentoGrid.Item>

					<BentoGrid.Item span={4}>
						<InfoCard title='Sign-in and registration' icon={<IconLogin aria-hidden='true' />}>
							<div className='divide-separator flex min-w-0 flex-col divide-y'>
								<SettingRow
									label='Registration'
									trailing={
										<Select variant='secondary' aria-label='Registration' className='w-40 shrink-0' value={configured.registrationPolicy} isDisabled={registrationSaving} onChange={(key) => void saveRegistration(String(key) as InstallationPolicy["registrationPolicy"])}>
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
										</Select>
									}
								/>
								<SettingRow
									label='Email code'
									detail={`${pluralize(configured.otpRequestLimit, "request")} per 5 minutes`}
									trailing={
										<Chip size='sm' variant='soft'>
											Always on
										</Chip>
									}
								/>
								<SettingRow
									label='Passkeys'
									trailing={
										<Chip size='sm' variant='soft'>
											Always on
										</Chip>
									}
								/>
								<div className='flex min-w-0 flex-col gap-2 pb-1'>
									<SettingRow
										label='Sign-in providers'
										detail={providers.length === 0 ? "None added" : undefined}
										trailing={
											<Button size='sm' variant='secondary' className='shrink-0' onPress={() => openProvider(null)}>
												<IconPlus size={16} aria-hidden='true' />
												Add provider
											</Button>
										}
									/>
									{providers.length > 0 && (
										<ResourceTable
											label='Sign-in providers'
											rows={providers}
											getId={([name]) => name}
											columns={[
												{
													id: "provider",
													label: "Provider",
													width: 130,
													render: ([name]) => <span className='truncate font-medium'>{oauthProviderNames[name]}</span>,
												},
												{
													id: "client",
													label: "Client ID",
													render: ([, value]) => <CopyableValue value={value.clientId} label='Client ID' tail={6} />,
												},
											]}
											renderMenu={([name]) => (
												<RowMenu
													label={"Actions for " + oauthProviderNames[name]}
													items={[
														{
															id: "edit",
															label: "Edit provider",
															icon: <IconPencil />,
															onAction: () => openProvider(name),
														},
														{
															id: "remove",
															label: "Remove provider",
															danger: true,
															onAction: () => setRemoving(name),
														},
													]}
												/>
											)}
											mobile={([name, value]) => ({ title: oauthProviderNames[name], detail: value.clientId })}
										/>
									)}
								</div>
							</div>
						</InfoCard>
					</BentoGrid.Item>

					<BentoGrid.Item span={8}>
						<InfoCard
							title='Limits and retention'
							icon={<IconAdjustments aria-hidden='true' />}
							action={
								<Button size='sm' variant='secondary' onPress={editPolicy}>
									<IconPencil size={16} aria-hidden='true' />
									Edit
								</Button>
							}
						>
							<div className='grid min-w-0 flex-1 gap-2.5 sm:grid-cols-3'>
								<LimitGroup
									title='Incoming requests'
									values={[
										{ label: "Maximum request size", value: kilobytes(data.settings.limits.body) },
										{ label: "Maximum size of request details", value: kilobytes(data.settings.limits.headers) },
									]}
								/>
								<LimitGroup
									title='Time limits'
									values={[
										{ label: "Time to accept a request", value: seconds(data.settings.deadlines.ingressMs) },
										{ label: "Time to process an event", value: seconds(data.settings.deadlines.processingMs) },
										{ label: "Time to wait for a reply", value: seconds(data.settings.deadlines.httpMs) },
									]}
								/>
								<LimitGroup
									title='Delivery and history'
									values={[
										{ label: "Default delivery attempts", value: formatNumber(configured.maxAttempts) },
										{ label: "Keep completed events", value: data.settings.eventRetentionDays === 0 ? "Forever" : pluralize(data.settings.eventRetentionDays, "day") },
									]}
								/>
							</div>
						</InfoCard>
					</BentoGrid.Item>

					<BentoGrid.Item span={12}>
						<LicenseCard />
					</BentoGrid.Item>
				</BentoGrid>
			)}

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
					<Modal.Dialog aria-label={confirmRetention ? "Delete old event history?" : "Edit limits and retention"} className='sm:max-w-2xl'>
						<Modal.CloseTrigger />
						<Modal.Header>
							<Modal.Heading>{confirmRetention ? "Delete old event history?" : "Edit limits and retention"}</Modal.Heading>
						</Modal.Header>
						<Modal.Body className='flex flex-col gap-6'>
							{policyDraft &&
								(confirmRetention ? (
									<p>Completed events older than {policyDraft.eventRetentionDays} days will be permanently deleted. Deliveries that are still waiting are kept. Deleted events cannot be recovered.</p>
								) : (
									<>
										{policyGroups.map((group) => (
											<section key={group.title} className='flex flex-col gap-3'>
												<h3 className='font-semibold'>{group.title}</h3>
												<div className='grid gap-4 sm:grid-cols-2'>
													{group.fields.map(({ key, label, min, max, unit, description }) => (
														<NumberField key={key} variant='secondary' isRequired value={(policyDraft[key] as number) / unit} minValue={min / unit} maxValue={max / unit} formatOptions={{ maximumFractionDigits: 3 }} onChange={(value) => setPolicyDraft((old) => old && { ...old, [key]: Number.isNaN(value) ? value : Math.round(value * unit) })}>
															<Label>{label}</Label>
															<NumberField.Group>
																<NumberField.DecrementButton />
																<NumberField.Input {...plainFieldProps} />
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
							isDisabled={!policyChanged || !installationPolicySettings.safeParse(policyDraft).success}
							variant={confirmRetention ? "danger" : "primary"}
							cancelLabel={confirmRetention ? "Back to settings" : "Cancel"}
							submitLabel={confirmRetention ? "Save and delete old events" : "Save"}
							onCancel={() => {
								if (confirmRetention) setConfirmRetention(false);
								else setPolicyDraft(null);
							}}
							onSubmit={() => void savePolicy()}
						/>
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>

			<Modal.Backdrop
				isOpen={editing !== null}
				onOpenChange={(open) => {
					if (!saving && !open) {
						setEditing(null);
						setClientSecret("");
					}
				}}
			>
				<Modal.Container placement='auto'>
					<Modal.Dialog className='w-full sm:max-w-lg'>
						<Modal.CloseTrigger />
						<Modal.Header>
							<Modal.Heading>{editing === "edit" ? `Edit ${oauthProviderNames[provider]}` : "Add provider"}</Modal.Heading>
						</Modal.Header>
						<Modal.Body className='flex flex-col gap-4'>
							<Select
								variant='secondary'
								aria-label='Provider'
								value={provider}
								isDisabled={editing === "edit"}
								onChange={(key) => {
									const name = String(key) as OAuthProvider;
									setProvider(name);
									setOptions(providerOptions(configured?.oauth[name]));
									setClientId(configured?.oauth[name]?.clientId ?? "");
									setClientIdError("");
									setClientSecret("");
								}}
							>
								<Label>Provider</Label>
								<Select.Trigger>
									<Select.Value />
									<Select.Indicator />
								</Select.Trigger>
								<Select.Popover>
									<ListBox disabledKeys={editing === "edit" ? [] : Object.keys(configured?.oauth ?? {})}>
										{Object.entries(oauthProviderNames).map(([id, name]) => {
											const added = editing !== "edit" && Boolean(configured?.oauth[id as OAuthProvider]);

											return (
												<ListBox.Item key={id} id={id} textValue={name}>
													<span className='flex min-w-0 flex-col'>
														<span>{name}</span>
														{added && <span className='text-muted text-xs'>Already added, edit it from the list</span>}
													</span>
													<ListBox.ItemIndicator />
												</ListBox.Item>
											);
										})}
									</ListBox>
								</Select.Popover>
							</Select>
							<TextField
								value={clientId}
								onChange={(value) => {
									setClientId(value);
									setClientIdError("");
								}}
								isInvalid={Boolean(clientIdError)}
							>
								<Label>{provider === "tiktok" ? "Client key" : "Client ID"}</Label>
								<PlainInput variant='secondary' />
								<FieldError>{clientIdError}</FieldError>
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
								<TextField key={key} value={String(options[key as keyof OAuthClient] ?? "")} onChange={(value) => setOptions((old) => ({ ...old, [key]: value || undefined }))}>
									<Label>{label}</Label>
									<PlainInput variant='secondary' />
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
								<Input type='password' variant='secondary' autoComplete='off' data-1p-ignore data-lpignore='true' data-bwignore placeholder={configured?.oauth[provider]?.secretConfigured ? "Leave blank to keep the saved secret" : "Enter the application secret"} />
							</TextField>
							<div className='flex min-w-0 flex-col gap-1'>
								<Label>Redirect address</Label>
								<p className='text-muted text-sm'>Add this address to the provider&apos;s application settings.</p>
								<div className='bg-surface-secondary flex min-w-0 items-center rounded-xl px-3 py-2'>
									<CopyableValue value={`${typeof window === "undefined" ? "" : window.location.origin}/api/auth/callback/${provider}`} label='Redirect address' tail={16} className='flex-1' />
								</div>
							</div>
						</Modal.Body>
						<DialogFooter busy={saving} submitLabel={editing === "edit" ? "Save provider" : "Add provider"} onCancel={() => setEditing(null)} onSubmit={() => void saveProvider()} />
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>

			<ConfirmDialog isOpen={removing !== null} onClose={() => setRemoving(null)} title={`Remove ${removing ? oauthProviderNames[removing] : ""} sign-in?`} confirmLabel='Remove provider' onConfirm={() => (removing ? saveProvider(removing) : undefined)}>
				People can no longer sign in with {removing ? oauthProviderNames[removing] : "this provider"}. Email codes and passkeys keep working.
			</ConfirmDialog>
		</Page>
	);
}
