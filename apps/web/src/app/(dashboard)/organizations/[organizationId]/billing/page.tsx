"use client";

import { use, useEffect, useRef, useState } from "react";
import { Button, Card, Chip, Link } from "@heroui/react";
import { IconCheck, IconFileInvoice, IconX } from "@tabler/icons-react";
import { useRouter, useSearchParams } from "next/navigation";

import { eventPackSize, liveSubscriptionStatuses, maxEventPacks, paidPlanIds, type BillingCommand, type BillingPrice, type BillingState, type BillingSubscription, type PaidPlanId } from "@contracts/billing";
import { planNames, planPresets, type OrganizationPlan, type PlanId } from "@contracts/plans";
import { api } from "@lib/api-client";
import { notify } from "@lib/feedback";
import { APP_LOCALE, formatDate, formatNumber, pluralize } from "@lib/format";
import { useApiResource } from "@lib/use-api-resource";
import { useDashboard } from "@components/shell/dashboard-context";
import { BentoGrid } from "@components/ui/bento-grid";
import { NumberStepper } from "@components/ui/cell-controls";
import { ConfirmDialog } from "@components/ui/confirm-dialog";
import { Page } from "@components/ui/page-header";
import { ErrorState, LoadingState, NoAccessState, NotFoundState } from "@components/ui/page-state";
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

	const query = useSearchParams();

	const paidSubscription = query.get("subscription_id");

	// The checkout names itself after every purchase; without a subscription it was for extra events.
	const paid = paidSubscription ?? query.get("checkout_id");

	const confirmed = useRef<string | null>(null);

	const [busy, setBusy] = useState<string | null>(null);
	const [pending, setPending] = useState<Pending | null>(null);

	// Back from the checkout: ask for what was bought instead of waiting for the provider's own notice.
	useEffect(() => {
		if (!paid || !me.billing || !allowed || confirmed.current === paid) return;
		confirmed.current = paid;
		const command: BillingCommand = paidSubscription ? { action: "refresh", subscriptionId: paidSubscription } : { action: "confirm_events", checkoutId: paid };

		void (async () => {
			for (let attempt = 0; attempt < 5; attempt++) {
				try {
					await api(path, { method: "POST", json: command });
					break;
				} catch {
					if (attempt === 4) notify.failed("The payment isn't confirmed yet", { description: "Your purchase appears here as soon as it is." });
					else await new Promise((resolve) => setTimeout(resolve, 2000));
				}
			}

			await Promise.all([refresh(), reload()]);
			router.replace(path);
		})();
	}, [paid, paidSubscription, me.billing, allowed, path, refresh, reload, router]);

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
			{!state || paid ? (
				resource.error && !paid ? (
					<ErrorState title='Billing is unavailable.' description={resource.error.message} onRetry={() => void refresh()} />
				) : (
					<LoadingState label={paid ? "Confirming your payment…" : "Loading your plan…"} />
				)
			) : (
				<>
					<Alerts state={state} name={name} onPortal={openPortal} onResume={resume} onKeep={keep} />
					{state.subscriptions.map((subscription) => (
						<SubscriptionCard key={subscription.id} subscription={subscription} price={state.prices[subscription.plan]} busy={busy !== null} onPortal={() => openPortal(subscription)} onCancel={() => setPending({ kind: "cancel", subscription })} />
					))}
					{(state.extraEvents.offer || state.extraEvents.left > 0) && <ExtraEventsCard extra={state.extraEvents} busy={busy !== null} onBuy={(packs) => start(run({ action: "buy_events", packs }, "Couldn't open the checkout"))} />}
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
	if (isUpgrade(subscription.plan, target)) return `You pay the difference for the time until ${until} now. After that, ${planNames[target]} renews${cost}.`;
	const { monthlyEvents, retentionDays } = planPresets[target];

	return `${planNames[subscription.kept?.plan ?? subscription.plan]} stays until ${until}. Then ${planNames[target]} starts${cost}, with ${formatNumber(monthlyEvents ?? 0)} events a month. Completed events older than ${pluralize(retentionDays ?? 0, "day")} are deleted.`;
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
	onCancel: () => void;
};

function SubscriptionCard({ subscription, price, busy, onPortal, onCancel }: SubscriptionCardProps) {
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

type ExtraEventsCardProps = {
	extra: BillingState["extraEvents"];
	busy: boolean;
	onBuy: (packs: number) => void;
};

function ExtraEventsCard({ extra: { left, offer }, busy, onBuy }: ExtraEventsCardProps) {
	const [packs, setPacks] = useState(1);

	const price = offer?.price;
	const cost = price ? ` for ${formatMoney(price.amount * packs, price.currency)}${price.taxIncluded ? "" : " plus tax"}` : "";

	return (
		<Card className='gap-4 p-5 sm:flex-row sm:items-center'>
			<div className='min-w-0 flex-1'>
				<h2 className='font-semibold'>Extra events</h2>
				<p className='text-muted mt-1 text-sm'>
					{left > 0 && <span className='text-foreground font-medium tabular-nums'>{formatNumber(left)} left. </span>}
					Used when the events of a month run out. They don&apos;t expire.
				</p>
			</div>
			{offer && (
				<div className='flex min-w-0 flex-wrap items-center gap-3'>
					<NumberStepper label='extra events' value={packs * eventPackSize} minValue={eventPackSize} maxValue={maxEventPacks * eventPackSize} step={eventPackSize} isDisabled={busy} onChange={(value) => setPacks(Math.round(value / eventPackSize))} />
					<Button variant='secondary' isDisabled={busy} onPress={() => onBuy(packs)}>
						Buy{cost}
					</Button>
				</div>
			)}
		</Card>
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
	// The stored numbers can differ from the preset when an operator adjusted them.
	const features = [...volume(current && state.plan ? state.plan : planPresets[plan]), ...included[plan]];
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
