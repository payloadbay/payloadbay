"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, FieldError, Form, Label, Spinner, TextField } from "@heroui/react";
import { PlainInput } from "@components/ui/plain-input";
import { api, ApiFailure } from "@lib/api-client";
import { authClient } from "@lib/auth-client";
import { notify } from "@lib/feedback";
import { useSignOut } from "@components/shell/account-menu";
import { ErrorState } from "@components/ui/page-state";
import { SlugField, slugHint, slugify, slugPattern } from "@components/ui/slug-field";
import { AuthCardSkeleton, AuthHeader, EmailText } from "@components/auth-card";

type OnboardingStatus = {
	authenticated: boolean;
	needsOrganization: boolean;
	registrationEnabled: boolean;
	blocked: boolean;
};

type OnboardingCheck = { redirect: string } | { error: string; account: string } | { account: string };

/** Only a signed-out visitor belongs on sign-in; anyone else who can't create an organization goes to the app. */
async function checkOnboarding(): Promise<OnboardingCheck> {
	try {
		const status = await api<OnboardingStatus>("/onboarding");
		if (!status.authenticated) return { redirect: "/login" };
		if (!status.needsOrganization) return { redirect: "/" };
		const session = await authClient.getSession().catch(() => null);

		return { account: session?.data?.user.email ?? "" };
	} catch {
		// Server messages ("Internal error") don't help here; the account footer stays so a wrong account can sign out.
		const session = await authClient.getSession().catch(() => null);

		return { error: "We couldn't check your account. Try again in a moment.", account: session?.data?.user.email ?? "" };
	}
}

export default function OnboardingPage() {
	const router = useRouter();

	const [state, setState] = useState<"loading" | "error" | "ready">("loading");
	const [loadError, setLoadError] = useState("");
	const [account, setAccount] = useState("");
	const [name, setName] = useState("");
	const [nameError, setNameError] = useState("");
	const [slug, setSlug] = useState("");
	const [slugError, setSlugError] = useState("");
	const [suggestion, setSuggestion] = useState("");
	const [editingSlug, setEditingSlug] = useState(false);
	const [creating, setCreating] = useState(false);
	const [signingOut, setSigningOut] = useState(false);

	const apply = useCallback(
		(result: OnboardingCheck) => {
			if ("redirect" in result) router.replace(result.redirect);
			else if ("error" in result) {
				setLoadError(result.error);
				setAccount(result.account);
				setState("error");
			} else {
				setAccount(result.account);
				setState("ready");
			}
		},
		[router],
	);

	useEffect(() => {
		let active = true;
		void checkOnboarding().then((result) => {
			if (active) apply(result);
		});

		return () => {
			active = false;
		};
	}, [apply]);

	async function retry() {
		setState("loading");
		apply(await checkOnboarding());
	}

	async function create() {
		setCreating(true);
		try {
			await api<{ organizationId: string; workspaceId: string }>("/onboarding", { method: "POST", json: { name: name.trim(), slug } });
			notify.done(`${name.trim()} is ready`, { description: "You’re its owner." });
			router.replace("/");
			router.refresh();
		} catch (cause) {
			if (cause instanceof ApiFailure && cause.code === "slug_conflict") {
				setEditingSlug(true);
				setSlugError("Another organization uses this URL name.");
				setSuggestion(`${slug.slice(0, 61)}-2`);
			} else notify.failed("Couldn't create the organization", { description: cause instanceof Error ? cause.message : undefined, retry: () => void create() });
			setCreating(false);
		}
	}

	function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (creating) return;
		const nameProblem = name.trim() ? "" : "Enter a name for your organization.";
		const slugProblem = nameProblem || slugPattern.test(slug) ? "" : slugHint;
		setNameError(nameProblem);
		setSlugError(slugProblem);
		setSuggestion("");
		if (slugProblem) setEditingSlug(true);
		if (!nameProblem && !slugProblem) void create();
	}

	const endSession = useSignOut();

	async function signOut() {
		setSigningOut(true);
		if (!(await endSession())) setSigningOut(false);
	}

	const footer = account && (
		<Card.Footer className='border-separator text-muted flex min-w-0 items-center justify-between gap-3 border-t pt-4 text-xs'>
			<span className='flex min-w-0 items-baseline gap-1'>
				<span className='shrink-0'>Signed in as</span>
				<EmailText email={account} className='text-foreground font-medium' />
			</span>
			<Button size='sm' variant='ghost' className='text-accent h-7 shrink-0 px-1.5 text-xs' isPending={signingOut} isDisabled={creating || signingOut} onPress={() => void signOut()}>
				{signingOut ? "Signing out…" : "Sign out"}
			</Button>
		</Card.Footer>
	);

	if (state === "loading") return <AuthCardSkeleton label='Checking your account…' />;
	if (state === "error")
		return (
			<>
				<Card.Content>
					<ErrorState title='Organization setup unavailable' description={loadError} onRetry={() => void retry()} />
				</Card.Content>
				{footer}
			</>
		);

	return (
		<>
			<AuthHeader title='Create your organization' description='Usually your company or team name.' />
			<Card.Content>
				<Form method='post' validationBehavior='aria' autoComplete='off' className='flex w-full flex-col items-stretch gap-4' onSubmit={submit}>
					<div className={editingSlug ? "flex flex-col gap-4" : "flex flex-col gap-1.5"}>
						<TextField
							name='organization'
							value={name}
							isInvalid={Boolean(nameError)}
							isReadOnly={creating}
							maxLength={100}
							autoFocus
							onChange={(next) => {
								setName(next);
								setNameError("");
								if (!editingSlug) setSlug(slugify(next));
							}}
						>
							<Label>Organization name</Label>
							<PlainInput variant='secondary' />
							<div className='min-h-5'>
								<FieldError className='px-0 leading-5'>{nameError}</FieldError>
							</div>
						</TextField>
						<SlugField
							value={slug}
							editing={editingSlug}
							onEdit={() => setEditingSlug(true)}
							isReadOnly={creating}
							error={slugError}
							onChange={(next) => {
								setSlug(next);
								setSlugError("");
								setSuggestion("");
							}}
							errorAction={
								suggestion && (
									<Button
										size='sm'
										variant='ghost'
										className='text-accent h-auto min-h-0 px-0 text-xs'
										onPress={() => {
											setSlug(suggestion);
											setSlugError("");
											setSuggestion("");
										}}
									>
										Use {suggestion}
									</Button>
								)
							}
						/>
					</div>

					<Button type='submit' fullWidth isPending={creating}>
						{creating && <Spinner size='sm' color='current' />}
						{creating ? "Creating organization…" : "Create organization"}
					</Button>
				</Form>
			</Card.Content>
			{footer}
		</>
	);
}
