"use client";

import { use, useEffect, useRef, useState, type FormEvent } from "react";
import { Button, Card, Chip, Description, FieldError, Form, Label, Link, Modal, TextField } from "@heroui/react";
import { IconCheck, IconFileInvoice, IconGauge, IconX } from "@tabler/icons-react";
import { useRouter, useSearchParams } from "next/navigation";

import { extraEventsUnit, liveSubscriptionStatuses, paidPlanIds, type BillingCommand, type BillingPrice, type BillingState, type BillingSubscription, type PaidPlanId } from "@contracts/billing";
import { planNames, planPresets, type OrganizationPlan, type PlanId } from "@contracts/plans";
import { api } from "@lib/api-client";
import { notify } from "@lib/feedback";
import { APP_LOCALE, formatDate, formatNumber, pluralize } from "@lib/format";
import { useApiResource } from "@lib/use-api-resource";
import { useDashboard } from "@components/shell/dashboard-context";
import { BentoGrid } from "@components/ui/bento-grid";
import { ConfirmDialog } from "@components/ui/confirm-dialog";
import { DialogFooter } from "@components/ui/dialog-form";
import { Page } from "@components/ui/page-header";
import { ErrorState, LoadingState, NoAccessState, NotFoundState } from "@components/ui/page-state";
import { PlainInput } from "@components/ui/plain-input";
import { ProblemAlert } from "@components/ui/problem-alert";
import { RefreshHint } from "@components/ui/refresh-hint";
import { RowMenu } from "@components/ui/row-menu";
import { StatusChip } from "@components/ui/status-chip";

const shownPlans = ["free", ...paidPlanIds] as const;

const planOrder: readonly PlanId[] = shownPlans;

const included: Record<(typeof shownPlans)[number], string[]> = {
	free: ["Unlimited projects and members"],
	starter: ["Unlimited projects and members"],
	business: ["Unlimited projects and members", "Roles for each workspace and project", "Audit log", "Required passkeys"],
};

type Pending = { kind: "change"; subscription: BillingSubscription; plan: PaidPlanId } | { kind: "cancel"; subscription: BillingSubscription };

export default function OrganizationBillingPage({ params }: { params: Promise<{ organizationId: string }> }) {
	const { organizationId } = use(params);

	const { organizations, me, reload } = useDashboard();

	const organization = organizations.find((item) => item.id === organizationId);
	const allowed = Boolean(organization?.permissions.includes("ownership.transfer"));
	const path = `/organizations/${organizationId}/billing`;

	const resource = useApiResource<BillingState>(me.billing && allowed ? path : null);

	const { refresh } = resource;

	const router = useRouter();

	const paidSubscription = useSearchParams().get("subscription_id");

	const confirmed = useRef<string | null>(null);

	const [busy, setBusy] = useState<string | null>(null);
	const [pending, setPending] = useState<Pending | null>(null);
	const [limiting, setLimiting] = useState<BillingSubscription | null>(null);

	// Back from the checkout: ask for the new subscription instead of waiting for the provider's own notice.
	useEffect(() => {
		if (!paidSubscription || !me.billing || !allowed || confirmed.current === paidSubscription) return;
		confirmed.current = paidSubscription;

		void (async () => {
			for (let attempt = 0; attempt < 5; attempt++) {
				try {
					await api(path, { method: "POST", json: { action: "refresh", subscriptionId: paidSubscription } satisfies BillingCommand });
					break;
				} catch {
					await new Promise((resolve) => setTimeout(resolve, 2000));
				}
			}

			await Promise.all([refresh(), reload()]);
			router.replace(path);
		})();
	}, [paidSubscription, me.billing, allowed, path, refresh, reload, router]);

	if (!organization || !me.billing) return <NotFoundState title={organization ? "Plans aren't sold here" : "Organization not found"} backHref={organization ? "/organizations/" + organizationId : "/organizations"} backLabel={organization ? `Back to ${organization.name}` : "Back to organizations"} />;
	if (!allowed) return <NoAccessState title={`Only owners can manage the plan of ${organization.name}`} description='Ask an owner to change it.' />;

	const { name } = organization;
	const state = resource.data;

	/** Runs a change and shows the new state. Throws after telling the user, so an open dialog stays open. */
	async function run(command: BillingCommand, failure: string) {
		setBusy(command.action);
		try {
			const { url } = await api<{ url?: string }>(path, { method: "POST", json: command });
			if (url) {
				window.location.assign(url);

				return;
			}

			await Promise.all([refresh(), reload()]);
			setBusy(null);
		} catch (cause) {
			setBusy(null);
			notify.failed(failure, { description: cause instanceof Error ? cause.message : "Try again in a moment." });
			throw cause;
		}
	}

	const change = (subscription: BillingSubscription, plan: PaidPlanId) => run({ action: "change", subscriptionId: subscription.id, plan }, `Couldn't switch to ${planNames[plan]}`);

	/** For buttons without a dialog: the notice about a failure is all there is to do. */
	const start = (action: Promise<void>) => void action.catch(() => undefined);

	const openPortal = (subscription: BillingSubscription) => start(run({ action: "portal", subscriptionId: subscription.id }, "Couldn't open invoices and payment"));

	const resume = (subscription: BillingSubscription) => start(run({ action: "resume", subscriptionId: subscription.id }, "Couldn't keep the subscription"));

	const keep = (subscription: BillingSubscription, plan: PaidPlanId) => start(change(subscription, plan));

	function choose(plan: (typeof shownPlans)[number]) {
		const subscription = state?.subscriptions[0];
		if (!subscription) {
			if (plan !== "free") start(run({ action: "checkout", plan }, "Couldn't open the checkout"));
		} else if (plan === "free") setPending({ kind: "cancel", subscription });
		// Still paid for, so going back needs no confirmation.
		else if (subscription.kept?.plan === plan) keep(subscription, plan);
		else setPending({ kind: "change", subscription, plan });
	}

	return (
		<Page title='Plan and billing' description={name} actions={<RefreshHint isRefreshing={resource.isRefreshing} />}>
			{!state || paidSubscription ? (
				resource.error && !paidSubscription ? (
					<ErrorState title='Billing is unavailable.' description={resource.error.message} onRetry={() => void refresh()} />
				) : (
					<LoadingState label={paidSubscription ? "Confirming your payment…" : "Loading your plan…"} />
				)
			) : (
				<>
					<Alerts state={state} name={name} onPortal={openPortal} onResume={resume} onKeep={keep} />
					{state.subscriptions.map((subscription) => (
						<SubscriptionCard key={subscription.id} subscription={subscription} price={state.prices[subscription.plan]} busy={busy !== null} onPortal={() => openPortal(subscription)} onLimit={() => setLimiting(subscription)} onCancel={() => setPending({ kind: "cancel", subscription })} />
					))}
					{state.plan?.id === "enterprise" ? (
						<Card className='gap-1 p-5'>
							<h2 className='font-semibold'>Enterprise</h2>
							<p className='text-muted text-sm'>Your limits come from your contract.</p>
						</Card>
					) : (
						<BentoGrid>
							{shownPlans.map((plan) => (
								<BentoGrid.Item key={plan} span={4}>
									<PlanCard plan={plan} state={state} busy={busy !== null} onChoose={() => choose(plan)} />
								</BentoGrid.Item>
							))}
						</BentoGrid>
					)}
					<p className='text-muted text-sm'>
						Need more events or help with a payment?{" "}
						<Link href={`mailto:${state.supportEmail}`} className='text-sm'>
							{state.supportEmail}
						</Link>
					</p>
				</>
			)}
			{limiting && <ExtraEventsLimitDialog current={limiting.extraEvents?.limit ?? null} onClose={() => setLimiting(null)} onSave={(limit) => run({ action: "limit_extra_events", subscriptionId: limiting.id, limit }, "Couldn't save the limit")} />}
			{state && pending && (
				<ConfirmDialog
					isOpen
					onClose={() => setPending(null)}
					status={pending.kind === "cancel" ? "danger" : "accent"}
					title={pending.kind === "cancel" ? `Cancel ${planNames[pending.subscription.plan]} for ${name}?` : `Switch ${name} to ${planNames[pending.plan]}?`}
					confirmLabel={pending.kind === "cancel" ? "Cancel subscription" : isUpgrade(pending.subscription.plan, pending.plan) ? "Pay and switch" : `Switch to ${planNames[pending.plan]}`}
					onConfirm={() => (pending.kind === "cancel" ? run({ action: "cancel", subscriptionId: pending.subscription.id }, "Couldn't cancel the subscription") : change(pending.subscription, pending.plan))}
				>
					{consequence(pending, state)}
				</ConfirmDialog>
			)}
		</Page>
	);
}

function isUpgrade(from: PlanId, to: PlanId) {
	return planOrder.indexOf(to) > planOrder.indexOf(from);
}

function periodEnd(subscription: BillingSubscription) {
	return subscription.currentPeriodEnd ? formatDate(subscription.currentPeriodEnd) : "the end of the paid period";
}

function formatMoney(amount: number, currency: string) {
	const format = new Intl.NumberFormat(APP_LOCALE, { style: "currency", currency, trailingZeroDisplay: "stripIfInteger" });

	return format.format(amount / 10 ** (format.resolvedOptions().maximumFractionDigits ?? 2));
}

/** "€3 per 100,000", or null when extra events aren't sold or their price isn't known right now. */
function extraPrice(price: BillingPrice | null) {
	return price && price.extraEvent !== null ? `${formatMoney(price.extraEvent * extraEventsUnit, price.currency)} per ${formatNumber(extraEventsUnit)}` : null;
}

function formatPrice({ amount, currency, taxIncluded }: BillingPrice) {
	return { amount: formatMoney(amount, currency), note: taxIncluded ? "a month, tax included" : "a month plus tax" };
}

function volume(plan: OrganizationPlan) {
	return [plan.monthlyEvents === null ? "Unlimited events" : `${formatNumber(plan.monthlyEvents)} events a month`, plan.retentionDays === null ? "Completed events kept as set by the instance" : `Completed events kept for ${pluralize(plan.retentionDays, "day")}`];
}

/** What happens to the money and to the data, before anything is changed. */
function consequence(pending: Pending, state: BillingState) {
	const { subscription } = pending;
	const until = periodEnd(subscription);
	const target = pending.kind === "cancel" ? "free" : pending.plan;
	const price = target === "free" ? null : state.prices[target];
	const cost = price ? ` for ${formatPrice(price).amount} ${formatPrice(price).note}` : "";
	const extra = target === "free" ? null : extraPrice(state.prices[target]);
	const extraCost = extra ? ` Extra events cost ${extra} plus tax from now on.` : "";
	if (isUpgrade(subscription.plan, target)) return `You pay the difference for the time until ${until} now. After that, ${planNames[target]} renews${cost}.${extraCost}`;
	const { monthlyEvents, retentionDays } = planPresets[target];

	return `${planNames[subscription.kept?.plan ?? subscription.plan]} stays until ${until}. Then ${planNames[target]} starts${cost}, with ${formatNumber(monthlyEvents ?? 0)} events a month. Completed events older than ${pluralize(retentionDays ?? 0, "day")} are deleted.${extraCost}`;
}

type AlertsProps = {
	state: BillingState;
	name: string;
	onPortal: (subscription: BillingSubscription) => void;
	onResume: (subscription: BillingSubscription) => void;
	onKeep: (subscription: BillingSubscription, plan: PaidPlanId) => void;
};

function Alerts({ state, name, onPortal, onResume, onKeep }: AlertsProps) {
	return (
		<>
			{state.subscriptions.length > 1 && <ProblemAlert status='warning' title={`${name} pays for ${state.subscriptions.length} subscriptions`} cause='Only the highest plan counts. Cancel the ones you don’t need.' />}
			{state.subscriptions.map((subscription) => {
				const plan = planNames[subscription.plan];
				const { kept } = subscription;
				if (subscription.status === "past_due") return <ProblemAlert key={subscription.id} title='The last payment failed' cause={`Update the payment method to keep ${plan}.`} action={{ label: "Update payment", onPress: () => onPortal(subscription) }} />;
				if (subscription.status === "scheduled_cancel") return <ProblemAlert key={subscription.id} status='warning' title={`${planNames[kept?.plan ?? subscription.plan]} ends on ${periodEnd(subscription)}`} cause={`${name} moves to Free then.`} action={{ label: `Keep ${plan}`, onPress: () => onResume(subscription) }} />;
				if (kept) return <ProblemAlert key={subscription.id} status='accent' title={`${plan} starts on ${formatDate(kept.until)}`} cause={`${planNames[kept.plan]} is paid until then.`} action={{ label: `Keep ${planNames[kept.plan]}`, onPress: () => onKeep(subscription, kept.plan) }} />;

				return null;
			})}
		</>
	);
}

type SubscriptionCardProps = {
	subscription: BillingSubscription;
	price: BillingPrice | null;
	busy: boolean;
	onPortal: () => void;
	onLimit: () => void;
	onCancel: () => void;
};

function SubscriptionCard({ subscription, price, busy, onPortal, onLimit, onCancel }: SubscriptionCardProps) {
	const { extraEvents } = subscription;
	const ends = subscription.status === "scheduled_cancel";
	const plan = planNames[subscription.plan];
	const formatted = price && formatPrice(price);
	const renewal = ends ? `Ends on ${periodEnd(subscription)}` : `Renews on ${periodEnd(subscription)}${formatted ? ` for ${formatted.amount}${price.taxIncluded ? "" : " plus tax"}` : ""}`;

	return (
		<Card className='flex-row items-center gap-4 p-5'>
			<div className='min-w-0 flex-1'>
				<div className='flex min-w-0 flex-wrap items-center gap-2'>
					<h2 className='font-semibold'>{plan} subscription</h2>
					<StatusChip domain='subscription' status={subscription.status satisfies (typeof liveSubscriptionStatuses)[number]} />
				</div>
				<p className='text-muted mt-1 text-sm'>{renewal}</p>
				{extraEvents && <p className='text-muted mt-1 text-sm'>{extraEventsText(extraEvents, price, periodEnd(subscription))}</p>}
			</div>
			<RowMenu
				label={`Actions for the ${plan} subscription`}
				size='md'
				items={[
					{
						id: "portal",
						label: "Invoices and payment",
						icon: <IconFileInvoice />,
						onAction: onPortal,
						isDisabled: busy,
					},
					...(extraEvents
						? [
								{
									id: "limit",
									label: "Limit extra events",
									icon: <IconGauge />,
									onAction: onLimit,
									isDisabled: busy,
								},
							]
						: []),
					...(ends
						? []
						: [
								{
									id: "cancel",
									label: "Cancel subscription",
									icon: <IconX />,
									danger: true,
									onAction: onCancel,
									isDisabled: busy,
								},
							]),
				]}
			/>
		</Card>
	);
}

/** What the extra events of this paid period cost so far, and when that is charged. */
function extraEventsText({ used, since, limit }: NonNullable<BillingSubscription["extraEvents"]>, price: BillingPrice | null, until: string) {
	const cost = used && price && price.extraEvent !== null ? `, ${formatMoney(Math.round(used * price.extraEvent), price.currency)} plus tax` : "";
	const counted = used ? `${formatNumber(used)} extra ${used === 1 ? "event" : "events"}${since ? ` since ${formatDate(since)}` : ""}${cost}. Charged a few days after ${until}.` : `No extra events${since ? ` since ${formatDate(since)}` : ""}.`;
	const allowed = limit === null ? "" : limit === 0 ? " Extra events are turned off." : ` Limit: ${formatNumber(limit)} a month.`;

	return counted + allowed;
}

type ExtraEventsLimitDialogProps = {
	current: number | null;
	onClose: () => void;
	/** Resolve to close; throw to keep it open, after telling the user. */
	onSave: (limit: number | null) => Promise<void>;
};

const maxExtraEvents = 1_000_000_000;

function ExtraEventsLimitDialog({ current, onClose, onSave }: ExtraEventsLimitDialogProps) {
	const [value, setValue] = useState(current === null ? "" : String(current));
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);

	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const digits = value.replace(/[\s.,]/g, "");
		if (!/^\d*$/.test(digits) || Number(digits) > maxExtraEvents) {
			setError(`Enter a whole number up to ${formatNumber(maxExtraEvents)}, or leave it empty.`);

			return;
		}

		setBusy(true);
		try {
			await onSave(digits ? Number(digits) : null);
			onClose();
		} catch {
			// The page reports the failure; the dialog keeps what was entered.
		} finally {
			setBusy(false);
		}
	}

	return (
		<Modal isOpen onOpenChange={(next) => !next && !busy && onClose()}>
			<Modal.Backdrop>
				<Modal.Container placement='auto'>
					<Modal.Dialog className='w-full max-w-md'>
						<Modal.CloseTrigger />
						<Modal.Header>
							<Modal.Heading>Limit extra events</Modal.Heading>
						</Modal.Header>
						<Modal.Body>
							<Form id='extra-events-limit' autoComplete='off' onSubmit={submit}>
								<TextField
									autoFocus
									value={value}
									isInvalid={Boolean(error)}
									onChange={(next) => {
										setValue(next);
										setError("");
									}}
								>
									<Label>Extra events a month at most</Label>
									<PlainInput inputMode='numeric' placeholder='No limit' />
									<Description>Beyond it, new requests are rejected until the next month. Leave it empty for no limit, or enter 0 to turn extra events off.</Description>
									<FieldError>{error}</FieldError>
								</TextField>
							</Form>
						</Modal.Body>
						<DialogFooter form='extra-events-limit' busy={busy} submitLabel='Save limit' onCancel={onClose} />
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>
		</Modal>
	);
}

type PlanCardProps = {
	plan: (typeof shownPlans)[number];
	state: BillingState;
	busy: boolean;
	onChoose: () => void;
};

function PlanCard({ plan, state, busy, onChoose }: PlanCardProps) {
	const current = state.plan?.id === plan;
	const subscription = state.subscriptions[0];
	const price = plan === "free" ? null : state.prices[plan];
	const formatted = price && formatPrice(price);
	const extra = extraPrice(price);
	// The stored numbers can differ from the preset when an operator adjusted them.
	const features = [...volume(current && state.plan ? state.plan : planPresets[plan]), ...(extra ? [`Extra events for ${extra} plus tax`] : []), ...included[plan]];
	const next = subscription && (subscription.status === "scheduled_cancel" ? "free" : subscription.plan);
	const settled = subscription && ["past_due", "scheduled_cancel"].includes(subscription.status);
	const available = !current && !settled && next !== plan && (plan !== "free" || Boolean(subscription));
	const upgrade = !state.plan || isUpgrade(state.plan.id, plan);

	return (
		<Card className={`h-full gap-4 p-5 ${current ? "outline-accent outline-1 -outline-offset-1" : ""}`}>
			<div>
				<div className='flex min-w-0 items-center justify-between gap-2'>
					<h2 className='font-semibold'>{planNames[plan]}</h2>
					{current && (
						<Chip size='sm' variant='soft' color='accent'>
							<Chip.Label>Current plan</Chip.Label>
						</Chip>
					)}
				</div>
				<p className='mt-2 flex flex-wrap items-baseline gap-x-1.5'>
					{plan === "free" ? (
						<span className='text-2xl font-semibold'>No charge</span>
					) : formatted ? (
						<>
							<span className='text-2xl font-semibold tabular-nums'>{formatted.amount}</span>
							<span className='text-muted text-sm'>{formatted.note}</span>
						</>
					) : (
						<span className='text-muted text-sm'>The price is shown at checkout</span>
					)}
				</p>
			</div>
			<ul className='flex flex-col gap-2 text-sm'>
				{features.map((feature) => (
					<li key={feature} className='flex min-w-0 items-start gap-2'>
						<IconCheck size={16} aria-hidden='true' className='text-success mt-0.5 shrink-0' />
						<span className='min-w-0'>{feature}</span>
					</li>
				))}
			</ul>
			{available && (
				<Button className='mt-auto w-full' variant={upgrade && plan !== "free" ? "primary" : "secondary"} isDisabled={busy} onPress={onChoose}>
					{plan === "free" ? "Cancel and go to Free" : subscription ? `Switch to ${planNames[plan]}` : `Buy ${planNames[plan]}`}
				</Button>
			)}
		</Card>
	);
}
