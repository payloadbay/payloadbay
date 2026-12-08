"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, FieldError, Form, Input, Label, Spinner, TextField, Description } from "@heroui/react";
import { api, ApiFailure } from "@lib/api-client";
import { authClient } from "@lib/auth-client";
import { notify } from "@lib/feedback";
import { resetApiCache } from "@lib/use-api-resource";
import { ErrorState } from "@components/ui/page-state";
import { slugify } from "@components/ui/dialog-form";
import { AuthCardSkeleton, AuthHeader } from "@components/auth-card";

type OnboardingStatus = {
	authenticated: boolean;
	needsOrganization: boolean;
	registrationEnabled: boolean;
	blocked: boolean;
};

const slugPattern = /^[a-z0-9][a-z0-9-]{0,62}$/;

type OnboardingCheck = { redirect: string } | { error: string } | { account: string };

/** Only a signed-out visitor belongs on sign-in; anyone else who can't create an organization goes to the app. */
async function checkOnboarding(): Promise<OnboardingCheck> {
	try {
		const status = await api<OnboardingStatus>("/onboarding");
		if (!status.authenticated) return { redirect: "/login" };
		if (!status.needsOrganization) return { redirect: "/" };
		const session = await authClient.getSession().catch(() => null);

		return { account: session?.data?.user.email ?? "" };
	} catch (cause) {
		return { error: cause instanceof Error ? cause.message : "Try again in a moment." };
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
				setSlugError("This slug is taken.");
				setSuggestion(`${slug.slice(0, 61)}-2`);
			} else notify.failed("Couldn't create the organization", { description: cause instanceof Error ? cause.message : undefined, retry: () => void create() });
			setCreating(false);
		}
	}

	function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (creating) return;
		const nameProblem = name.trim() ? "" : "Enter a name for your organization.";
		const slugProblem = nameProblem || slugPattern.test(slug) ? "" : "Use lowercase letters, numbers and dashes.";
		setNameError(nameProblem);
		setSlugError(slugProblem);
		setSuggestion("");
		if (slugProblem) setEditingSlug(true);
		if (!nameProblem && !slugProblem) void create();
	}

	async function signOut() {
		setSigningOut(true);
		await fetch("/api/auth/sign-out", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).catch(() => {});
		resetApiCache();
		router.replace("/login");
		router.refresh();
	}

	if (state === "loading") return <AuthCardSkeleton label='Checking your account…' />;
	if (state === "error") return <ErrorState title='Organization setup unavailable' description={loadError} retryLabel='Retry setup' onRetry={() => void retry()} />;

	return (
		<>
			<AuthHeader title='Create your organization' description='Usually your company or team name.' />
			<Card.Content>
				<Form validationBehavior='aria' className='flex w-full flex-col items-stretch gap-4' onSubmit={submit}>
					<div className='flex flex-col gap-1.5'>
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
							<Input variant='secondary' autoComplete='organization' />
							<FieldError>{nameError}</FieldError>
						</TextField>
						{!editingSlug && (
							<p className='text-muted flex min-h-7 min-w-0 items-center gap-1.5 text-xs'>
								<span className='shrink-0'>Slug</span>
								<code className='text-foreground/90 min-w-0 truncate font-mono' title={slug}>
									{slug || "—"}
								</code>
								{!creating && (
									<Button size='sm' variant='ghost' className='text-accent h-7 shrink-0 px-1.5 text-xs' onPress={() => setEditingSlug(true)}>
										Edit
									</Button>
								)}
							</p>
						)}
					</div>

					{editingSlug && (
						<TextField
							name='slug'
							value={slug}
							isInvalid={Boolean(slugError)}
							isReadOnly={creating}
							maxLength={63}
							onChange={(next) => {
								setSlug(next);
								setSlugError("");
								setSuggestion("");
							}}
						>
							<Label>Slug</Label>
							<Input variant='secondary' className='font-mono' spellCheck={false} />
							<FieldError className='flex flex-wrap items-center gap-x-1'>
								{slugError}
								{suggestion && (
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
								)}
							</FieldError>
							<Description>Lowercase letters, numbers and dashes.</Description>
						</TextField>
					)}

					<Button type='submit' fullWidth isPending={creating}>
						{creating && <Spinner size='sm' color='current' />}
						{creating ? "Creating organization…" : "Create organization"}
					</Button>
				</Form>
			</Card.Content>
			{account && (
				<Card.Footer className='border-separator text-muted flex min-w-0 items-center justify-between gap-3 border-t pt-4 text-xs'>
					<span className='min-w-0 truncate'>
						Signed in as{" "}
						<b className='text-foreground font-medium' title={account}>
							{account}
						</b>
					</span>
					<Button size='sm' variant='ghost' className='text-accent h-7 shrink-0 px-1.5 text-xs' isDisabled={creating || signingOut} onPress={() => void signOut()}>
						Sign out
					</Button>
				</Card.Footer>
			)}
		</>
	);
}
