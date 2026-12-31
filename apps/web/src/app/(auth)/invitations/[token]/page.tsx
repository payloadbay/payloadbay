"use client";

import { use, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Alert, Button, Card, Chip, Label, Spinner, TextField, buttonVariants } from "@heroui/react";
import { IconAlertTriangle, IconCircleCheck, IconClockX, IconLink, IconLogout, IconUserPlus } from "@tabler/icons-react";
import { api } from "@lib/api-client";
import { useInstanceLinks } from "@lib/app-providers";
import { notify } from "@lib/feedback";
import { formatDate, formatDateTime, pluralize } from "@lib/format";
import type { MeProfile } from "@types";
import { ErrorState } from "@components/ui/page-state";
import { CopyableValue } from "@components/ui/copyable-value";
import { PlainInput } from "@components/ui/plain-input";
import { useSignOut } from "@components/shell/account-menu";
import { AuthPanel } from "@components/auth-panel";
import { AuthCardSkeleton, AuthHeader, IdentityRow } from "@components/auth-card";
import { CodeRequestFailure, sendSignInCode } from "@components/auth-code-step";

type InvitationGrant = { scope: { type: string; id: string; name?: string | null }; role: string };

type Invitation = {
	email: string;
	expiresAt: string;
	grants: InvitationGrant[];
	invitedBy?: string | null;
};

type ClosedReason = "expired" | "cancelled" | "accepted";

type ClosedInvitation = { state: ClosedReason; expiresAt: string; grants: InvitationGrant[] };

type LoadState = { state: "loading" } | { state: "not-found"; me: MeProfile | null } | { state: "closed"; invitation: ClosedInvitation; me: MeProfile | null } | { state: "error"; reference?: string } | { state: "ready"; invitation: Invitation; me: MeProfile | null };

/** Broadest first: the title names the widest scope an invitation grants. */
const scopeOrder = ["instance", "organization", "workspace", "project"];

const scopeNames: Record<string, string> = {
	instance: "Instance",
	organization: "Organization",
	workspace: "Workspace",
	project: "Project",
};

const roleNames: Record<string, string> = {
	owner: "Owner",
	admin: "Admin",
	operator: "Operator",
	viewer: "Viewer",
	custom: "Custom role",
};

/** One line per role, in the members page's words, so the chip on screen is explained. */
const roleDescriptions: Record<string, string> = {
	owner: "Everything, including transferring ownership",
	admin: "Everything except transferring ownership",
	operator: "Read events and payloads, replay, pause routes, read and test code",
	viewer: "See routes, events and alerts, not payloads",
};

/** Where accepting lands: the broadest granted scope (a project opens the project, others their Overview). */
const scopePaths: Record<string, string> = {
	organization: "/organizations/",
	workspace: "/workspaces/",
	project: "/projects/",
};

function scopeName(type: string) {
	return scopeNames[type] ?? type.charAt(0).toUpperCase() + type.slice(1);
}

function roleName(role: string) {
	return roleNames[role] ?? role.charAt(0).toUpperCase() + role.slice(1);
}

function broadestGrant(grants: InvitationGrant[]) {
	return [...grants].sort((a, b) => scopeOrder.indexOf(a.scope.type) - scopeOrder.indexOf(b.scope.type))[0];
}

/** The broadest invited place by name ("admin-flows"); "a project" only when the name is unknown. */
function invitationTarget(grants: InvitationGrant[]) {
	const broadest = broadestGrant(grants);
	const type = broadest?.scope.type ?? "instance";
	if (type === "instance") return "Payload Bay";
	if (broadest?.scope.name) return broadest.scope.name;

	return `${/^[aeiou]/.test(type) ? "an" : "a"} ${type}`;
}

function landingPath(grants: InvitationGrant[]) {
	const broadest = broadestGrant(grants);
	const base = broadest && scopePaths[broadest.scope.type];

	return base ? base + broadest.scope.id : "/";
}

/** The signed-in person, or null. Any failure reads as signed out: the sign-in step still works from there. */
async function loadMe() {
	return api<MeProfile>("/me").catch(() => null);
}

/**
 * The invitation first, then who is signed in. Only a failure of the invitation itself shows an error, and only a
 * server failure offers Try again; a bad or used link says so instead.
 */
async function loadInvitation(token: string): Promise<LoadState> {
	let response: Response;
	try {
		response = await fetch("/api/v1/invitations/token/" + encodeURIComponent(token), { credentials: "same-origin", headers: { "x-payloadbay-csrf": "1" } });
	} catch {
		return { state: "error" };
	}

	const body = (await response.json().catch(() => null)) as (Invitation & { state?: string }) | ClosedInvitation | { error?: { correlationId?: string } } | null;
	if (response.ok && body && "email" in body) return { state: "ready", invitation: body, me: await loadMe() };
	if (response.status === 410 && body && "state" in body && ["expired", "cancelled", "accepted"].includes(body.state as string)) return { state: "closed", invitation: body as ClosedInvitation, me: await loadMe() };
	if (response.status >= 400 && response.status < 500) return { state: "not-found", me: await loadMe() };

	return { state: "error", reference: body && "error" in body ? body.error?.correlationId : undefined };
}

/** "in 6 days", "in 5 hr", with the exact time in the tooltip. */
function ExpiresIn({ value }: { value: string }) {
	const [now] = useState(() => Date.now());

	const date = new Date(value);
	const left = date.getTime() - now;
	const days = Math.floor(left / 86_400_000);
	const hours = Math.max(1, Math.round(left / 3_600_000));
	const label = days >= 1 ? `in ${pluralize(days, "day")}` : `in ${pluralize(hours, "hour")}`;

	return (
		<time dateTime={date.toISOString()} title={formatDateTime(date)}>
			{label}
		</time>
	);
}

function InvitationSummary({ invitation }: { invitation: Invitation }) {
	return (
		<dl className='bg-surface-secondary divide-separator flex flex-col divide-y rounded-2xl px-3.5 py-1 text-[0.8125rem] leading-[1.125rem]'>
			{invitation.grants.map((grant) => {
				const description = roleDescriptions[grant.role];

				return (
					<div key={grant.scope.type + grant.scope.id} className='grid grid-cols-[4.75rem_minmax(0,1fr)] items-center gap-2.5 py-2.5'>
						<dt className='text-muted'>{scopeName(grant.scope.type)}</dt>
						<dd className='flex min-w-0 items-center gap-1.5'>
							{grant.scope.name && (
								<span className='min-w-0 truncate font-medium' title={grant.scope.name}>
									{grant.scope.name}
								</span>
							)}
							<Chip size='sm' variant='soft' color='accent' className='shrink-0'>
								<Chip.Label>{roleName(grant.role)}</Chip.Label>
							</Chip>
							{description && !grant.scope.name && (
								<small className='text-muted min-w-0 truncate text-xs' title={description}>
									{description}
								</small>
							)}
						</dd>
					</div>
				);
			})}
			{invitation.invitedBy && (
				<div className='grid grid-cols-[4.75rem_minmax(0,1fr)] items-center gap-2.5 py-2.5'>
					<dt className='text-muted'>Invited by</dt>
					<dd className='min-w-0 truncate' title={invitation.invitedBy}>
						{invitation.invitedBy}
					</dd>
				</div>
			)}
			<div className='grid grid-cols-[4.75rem_minmax(0,1fr)] items-center gap-2.5 py-2.5'>
				<dt className='text-muted'>Expires</dt>
				<dd className='min-w-0 truncate'>
					<ExpiresIn value={invitation.expiresAt} />
				</dd>
			</div>
		</dl>
	);
}

/** What a link that can no longer be used says, and where it leads instead. */
function ClosedInvitationCard({ invitation, me }: { invitation: ClosedInvitation | null; me: MeProfile | null }) {
	const reason = invitation?.state;
	const place = invitation && reason === "accepted" ? broadestGrant(invitation.grants) : undefined;
	const placeName = place?.scope.name ?? (place ? scopeName(place.scope.type).toLowerCase() : "");

	const title = reason === "accepted" ? (placeName ? `You already joined ${placeName}` : "This invitation was already accepted") : reason === "expired" ? "This invitation expired" : reason === "cancelled" ? "This invitation was cancelled" : "This invitation link doesn’t work";

	const description = reason === "accepted" ? (me ? "Open it from here." : "Sign in to open it.") : reason === "expired" ? `It expired on ${formatDate(invitation!.expiresAt)}. Ask the person who invited you to send a new one.` : reason === "cancelled" ? "Ask the person who invited you to send a new one." : "Check that you opened the whole link from the email, or ask for a new invitation.";

	const primary = reason === "accepted" && me && place ? { href: landingPath(invitation!.grants), label: placeName ? `Open ${placeName}` : "Open Payload Bay" } : me ? { href: "/", label: "Go to Overview" } : { href: "/login", label: "Sign in" };

	return (
		<>
			<AuthHeader icon={reason === "expired" ? <IconClockX size={24} aria-hidden='true' /> : reason === "accepted" ? <IconCircleCheck size={24} aria-hidden='true' /> : <IconLink size={24} aria-hidden='true' />} iconTone={reason === "accepted" ? "success" : reason ? "warning" : "neutral"} title={title} description={description} />
			<Card.Content>
				<Link href={primary.href} className={buttonVariants({ variant: reason === "accepted" ? "primary" : "secondary", fullWidth: true })}>
					<span className='min-w-0 truncate'>{primary.label}</span>
				</Link>
			</Card.Content>
		</>
	);
}

/** Accounts created by an invitation start with the address's local part as their name. */
function hasPlaceholderName(me: MeProfile) {
	return !me.user.name || me.user.name === me.user.email.split("@")[0];
}

export default function InvitationPage({ params }: { params: Promise<{ token: string }> }) {
	const { token } = use(params);

	const router = useRouter();

	const endSession = useSignOut({ stay: true });
	const { captchaUrl } = useInstanceLinks();

	const [load, setLoad] = useState<LoadState>({ state: "loading" });
	const [accepting, setAccepting] = useState(false);
	const [switching, setSwitching] = useState(false);
	const [signingOut, setSigningOut] = useState(false);
	const [codeSentAt, setCodeSentAt] = useState<number | undefined>(undefined);
	const [name, setName] = useState<string | null>(null);

	useEffect(() => {
		let active = true;
		void loadInvitation(token).then((result) => {
			if (active) setLoad(result);
		});

		return () => {
			active = false;
		};
	}, [token]);

	async function retry() {
		setLoad({ state: "loading" });
		setLoad(await loadInvitation(token));
	}

	if (load.state === "loading") return <AuthCardSkeleton label='Loading invitation…' />;

	if (load.state === "error")
		return (
			<Card.Content className='flex flex-col items-center gap-3'>
				<ErrorState title='Invitation didn’t load' description='We couldn’t load this invitation. Try again in a moment.' onRetry={() => void retry()} />
				{load.reference && (
					<div className='text-muted flex max-w-full min-w-0 items-center gap-1.5 text-xs'>
						<span className='shrink-0'>Reference</span>
						<CopyableValue value={load.reference} label='Reference' tail={6} />
					</div>
				)}
			</Card.Content>
		);

	if (load.state === "not-found") return <ClosedInvitationCard invitation={null} me={load.me} />;

	if (load.state === "closed") return <ClosedInvitationCard invitation={load.invitation} me={load.me} />;

	const { invitation, me } = load;

	const target = invitationTarget(invitation.grants);
	const title = "Join " + target;
	const returnTo = "/invitations/" + token;
	const askName = me !== null && hasPlaceholderName(me);
	const displayName = name ?? (me && askName ? "" : (me?.user.name ?? ""));

	async function accept() {
		setAccepting(true);
		try {
			// A new account gets the name it was asked for; a failure here doesn't block joining.
			if (askName && displayName.trim()) await fetch("/api/auth/update-user", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: displayName.trim() }) }).catch(() => undefined);
			await api("/invitations/accept", { method: "POST", json: { token } });
			const roles = [...new Set(invitation.grants.map((grant) => roleName(grant.role)))].join(", ");
			notify.done(`You joined ${target}`, { description: `As ${roles}.` });
			router.replace(landingPath(invitation.grants));
			router.refresh();
		} catch (cause) {
			notify.failed("Couldn't accept the invitation", { description: cause instanceof Error ? cause.message : undefined, retry: () => void accept() });
			setAccepting(false);
		}
	}

	async function switchToInvitedAccount() {
		setSwitching(true);
		if (!(await endSession())) {
			setSwitching(false);

			return;
		}

		try {
			await sendSignInCode(invitation.email, captchaUrl);
			setCodeSentAt(Date.now());
		} catch (cause) {
			// Signed out either way; a refused code request leaves the locked sign-in step to retry from.
			if (!(cause instanceof CodeRequestFailure && cause.rateLimited)) notify.failed("Couldn't send the code", { description: cause instanceof Error ? cause.message : undefined });
		}

		setLoad({ state: "ready", invitation, me: null });
		setSwitching(false);
	}

	async function switchAccount() {
		setSigningOut(true);
		if (await endSession()) setLoad({ state: "ready", invitation, me: null });
		setSigningOut(false);
	}

	const header = <AuthHeader title={title} description={invitation.invitedBy ? `${invitation.invitedBy} invited you` : undefined} />;

	if (!me)
		return (
			<AuthPanel
				key={codeSentAt ?? "sign-in"}
				lockedEmail={invitation.email}
				returnTo={returnTo}
				codeSentAt={codeSentAt}
				onSignedIn={async () => setLoad(await loadInvitation(token))}
				introLabel='Sign in to accept'
				intro={
					<>
						{header}
						<InvitationSummary invitation={invitation} />
					</>
				}
				codeLead={
					<p className='text-muted mb-2 flex min-w-0 items-center gap-2 text-xs'>
						<IconUserPlus size={14} aria-hidden='true' className='shrink-0' />
						<span className='shrink-0'>Invitation to</span>
						<b className='text-foreground min-w-0 truncate font-medium'>{target}</b>
					</p>
				}
			/>
		);

	const matches = me.user.email.toLowerCase() === invitation.email.toLowerCase();

	return (
		<>
			{header}
			<Card.Content className='flex flex-col gap-4'>
				<InvitationSummary invitation={invitation} />
				{matches ? (
					<>
						<IdentityRow email={me.user.email} icon={<IconCircleCheck size={16} className='text-success' />} note='signed in' />
						{askName && (
							<TextField name='name' value={displayName} onChange={setName} maxLength={100} isReadOnly={accepting}>
								<Label>
									Your name <span className='text-muted font-normal'>(optional)</span>
								</Label>
								<PlainInput placeholder={me.user.email.split("@")[0]} autoComplete='name' />
							</TextField>
						)}
						<Button fullWidth isPending={accepting} onPress={() => void accept()}>
							{accepting && <Spinner size='sm' color='current' />}
							<span className='min-w-0 truncate'>{accepting ? `Joining ${target}…` : `Accept and open ${target.replace(/^an? /, "")}`}</span>
						</Button>
					</>
				) : (
					<>
						<Alert status='warning'>
							<Alert.Indicator>
								<IconAlertTriangle size={18} aria-hidden='true' />
							</Alert.Indicator>
							<Alert.Content className='min-w-0'>
								<Alert.Title className='wrap-anywhere'>This invitation is for {invitation.email}</Alert.Title>
								<Alert.Description className='wrap-anywhere'>
									You’re signed in as <b className='font-medium'>{me.user.email}</b>.
								</Alert.Description>
							</Alert.Content>
						</Alert>
						<Button fullWidth isPending={switching} onPress={() => void switchToInvitedAccount()}>
							{switching ? <Spinner size='sm' color='current' /> : <IconLogout size={18} aria-hidden='true' />}
							<span className='min-w-0 truncate'>Switch to {invitation.email}</span>
						</Button>
					</>
				)}
			</Card.Content>
			{matches && (
				<Card.Footer className='border-separator text-muted flex items-center justify-center gap-1 border-t pt-4 text-xs'>
					<span>Not you?</span>
					<Button size='sm' variant='ghost' className='text-accent h-7 px-1.5 text-xs' isPending={signingOut} isDisabled={accepting || signingOut} onPress={() => void switchAccount()}>
						{signingOut ? "Signing out…" : "Switch account"}
					</Button>
				</Card.Footer>
			)}
		</>
	);
}
