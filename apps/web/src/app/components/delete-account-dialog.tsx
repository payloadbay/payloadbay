"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Skeleton } from "@heroui/react";
import { ConfirmDialog } from "@components/ui/confirm-dialog";
import { ProblemAlert } from "@components/ui/problem-alert";
import { api } from "@lib/api-client";
import { authClient } from "@lib/auth-client";
import { notify } from "@lib/feedback";
import { resetApiCache, useApiResource } from "@lib/use-api-resource";
import type { AccountDeletionCheck } from "@contracts/account";

/** Names shown before the rest is summed up, so the dialog stays readable on phones. */
const listLimit = 5;

function Names({ label, items }: { label: string; items: { id: string; text: string }[] }) {
	return (
		<ul aria-label={label} className='text-foreground flex min-w-0 flex-col gap-1'>
			{items.slice(0, listLimit).map((item) => (
				<li key={item.id} className='truncate' title={item.text}>
					{item.text}
				</li>
			))}
			{items.length > listLimit && <li className='text-muted'>and {items.length - listLimit} more</li>}
		</ul>
	);
}

function Blocked({ places }: { places: AccountDeletionCheck["blockedBy"] }) {
	return (
		<div className='flex min-w-0 flex-col gap-3'>
			<p>You are the only owner of the places below. Make someone else an owner first. An organization nobody needs can be archived instead.</p>
			<ul aria-label='Places that need another owner' className='divide-separator flex min-w-0 flex-col divide-y'>
				{places.map((place) => {
					const name = place.name ?? "This instance";

					return (
						<li key={place.id} className='flex min-w-0 items-center justify-between gap-3 py-2'>
							<span className='text-foreground min-w-0 truncate font-medium'>{name}</span>
							<Link href={place.type === "instance" ? "/admin/members" : `/organizations/${place.id}/members`} aria-label={`Open members of ${name}`} className='button button--sm button--secondary shrink-0'>
								Open members
							</Link>
						</li>
					);
				})}
			</ul>
		</div>
	);
}

function Consequences({ check }: { check: AccountDeletionCheck }) {
	const stopping = [...check.apiKeys.map((key) => ({ id: key.id, text: `${key.name} · API key in ${key.scope.name}` })), ...check.cranes.map((crane) => ({ id: crane.id, text: `${crane.name ?? "Unnamed Crane"} · Crane in ${crane.project.name}` }))];

	return (
		<div className='flex min-w-0 flex-col gap-3'>
			<p>Your account is deleted right away. This can&apos;t be undone.</p>
			<p>Your sign-in methods, sessions, memberships, notification settings and personal API keys are removed, and open invitations you sent are cancelled.</p>
			<p>What you made stays: routes, scripts, versions and audit entries remain and show &quot;Deleted user&quot; instead of your name.</p>
			{stopping.length > 0 && (
				<div className='flex min-w-0 flex-col gap-2'>
					<p>These act with your access and stop working. Ask a colleague to replace them first:</p>
					<Names label='Stops working' items={stopping} />
				</div>
			)}
			{!check.signedInRecently && <ProblemAlert status='warning' title='Sign in again to continue' cause='Deleting an account needs a sign-in from the last 10 minutes. You return to this page afterwards.' />}
		</div>
	);
}

/** Deletes the signed-in person's account after naming what blocks it, what stays and what stops working. */
export function DeleteAccountDialog({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
	const router = useRouter();

	const { data: check, error, refresh } = useApiResource<AccountDeletionCheck>(isOpen ? "/me/deletion" : null);

	const blocked = Boolean(check?.blockedBy.length);
	const needsSignIn = Boolean(check && !blocked && !check.signedInRecently);

	async function signInAgain() {
		const result = await authClient.signOut();
		if (result.error) {
			notify.failed("Couldn't restart sign-in", { description: result.error.message });
			throw Error("Sign-out failed");
		}

		resetApiCache();
		router.push("/login?returnTo=/account");
	}

	async function remove() {
		try {
			await api("/me", { method: "DELETE" });
		} catch (cause) {
			notify.failed("Couldn't delete your account", { description: cause instanceof Error ? cause.message : undefined });
			// Ownership or the sign-in time may have changed since the dialog opened; show the current state.
			await refresh();
			throw cause;
		}

		// The session no longer exists on the server; this only clears the browser's cookies.
		await authClient.signOut().catch(() => undefined);
		resetApiCache();
		notify.done("Your account was deleted");
		router.replace("/login");
	}

	return (
		<ConfirmDialog isOpen={isOpen} onClose={onClose} title={blocked ? "Your account can't be deleted yet" : "Delete your account?"} confirmLabel={needsSignIn ? "Sign in again" : "Delete account"} status={needsSignIn ? "warning" : "danger"} isConfirmDisabled={!check || blocked} onConfirm={needsSignIn ? signInAgain : remove}>
			{check ? (
				blocked ? (
					<Blocked places={check.blockedBy} />
				) : (
					<Consequences check={check} />
				)
			) : error ? (
				<ProblemAlert status='warning' title="Couldn't check your account" cause={error.message} action={{ label: "Try again", onPress: () => void refresh() }} />
			) : (
				<div role='status' aria-label='Checking your account…' className='flex flex-col gap-2'>
					<Skeleton className='h-4 w-full rounded' />
					<Skeleton className='h-4 w-2/3 rounded' />
				</div>
			)}
		</ConfirmDialog>
	);
}
