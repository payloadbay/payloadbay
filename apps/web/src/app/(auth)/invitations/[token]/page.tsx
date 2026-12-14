"use client";

import { use, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Alert, Button, Card, Chip, Spinner, buttonVariants } from "@heroui/react";
import { IconAlertTriangle, IconCircleCheck, IconLink, IconLogout, IconUserPlus } from "@tabler/icons-react";
import { api, ApiFailure } from "@lib/api-client";
import { notify } from "@lib/feedback";
import { resetApiCache } from "@lib/use-api-resource";
import { formatDate } from "@lib/format";
import type { MeProfile } from "@types";
import { ErrorState } from "@components/ui/page-state";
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

type LoadState = { state: "loading" } | { state: "not-found" } | { state: "error"; message: string } | { state: "ready"; invitation: Invitation; me: MeProfile | null };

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
	admin: "Members, settings, code and secrets",
	operator: "Replay, pause routes, edit and publish code",
	viewer: "Read events and configuration",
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

async function loadInvitation(token: string): Promise<LoadState> {
	try {
		const [invitation, me] = await Promise.all([
			api<Invitation>("/invitations/token/" + encodeURIComponent(token)),
			api<MeProfile>("/me").catch((cause) => {
				if (cause instanceof ApiFailure && cause.status === 401) return null;
				throw cause;
			}),
		]);

		return { state: "ready", invitation, me };
	} catch (cause) {
		if (cause instanceof ApiFailure && cause.status === 404) return { state: "not-found" };

		return { state: "error", message: cause instanceof Error ? cause.message : "Try again in a moment." };
	}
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
					<time dateTime={new Date(invitation.expiresAt).toISOString()}>{formatDate(invitation.expiresAt)}</time>
				</dd>
			</div>
		</dl>
	);
}

export default function InvitationPage({ params }: { params: Promise<{ token: string }> }) {
	const { token } = use(params);

	const router = useRouter();

	const [load, setLoad] = useState<LoadState>({ state: "loading" });
	const [accepting, setAccepting] = useState(false);
	const [switching, setSwitching] = useState(false);
	const [codeSentAt, setCodeSentAt] = useState<number | undefined>(undefined);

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

	async function signOut() {
		await fetch("/api/auth/sign-out", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
		resetApiCache();
	}

	if (load.state === "loading") return <AuthCardSkeleton label='Loading invitation…' />;

	if (load.state === "error") return <ErrorState title='Invitation didn’t load' description={load.message} onRetry={() => void retry()} />;

	if (load.state === "not-found")
		return (
			<>
				<AuthHeader icon={<IconLink size={24} aria-hidden='true' />} title='This invitation can’t be used' />
				<Card.Content>
					<Link href='/login' className={buttonVariants({ variant: "secondary", fullWidth: true })}>
						Go to sign in
					</Link>
				</Card.Content>
			</>
		);

	const { invitation, me } = load;

	const target = invitationTarget(invitation.grants);
	const title = "Join " + target;
	const returnTo = "/invitations/" + token;

	async function accept() {
		setAccepting(true);
		try {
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
		try {
			await signOut();
			await sendSignInCode(invitation.email);
			setCodeSentAt(Date.now());
		} catch (cause) {
			// Signed out either way; a refused code request leaves the locked sign-in step to retry from.
			if (!(cause instanceof CodeRequestFailure && cause.rateLimited)) notify.failed("Couldn't send the code", { description: cause instanceof Error ? cause.message : undefined });
		}

		setLoad({ state: "ready", invitation, me: null });
		setSwitching(false);
	}

	const header = <AuthHeader title={title} />;

	if (!me)
		return (
			<AuthPanel
				key={codeSentAt ?? "sign-in"}
				lockedEmail={invitation.email}
				returnTo={returnTo}
				codeSentAt={codeSentAt}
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
					<Button
						size='sm'
						variant='ghost'
						className='text-accent h-7 px-1.5 text-xs'
						isDisabled={accepting}
						onPress={async () => {
							await signOut();
							setLoad({ state: "ready", invitation, me: null });
						}}
					>
						Switch account
					</Button>
				</Card.Footer>
			)}
		</>
	);
}
