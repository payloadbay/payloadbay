"use client";

import { oauthProviderNames, type OAuthProvider } from "@contracts/oauth";
import { authClient } from "@lib/auth-client";
import { notify } from "@lib/feedback";
import { api } from "@lib/api-client";
import { useInstanceLinks } from "@lib/app-providers";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ComponentType, type FormEvent, type ReactNode } from "react";
import { Alert, Button, Card, FieldError, Form, Input, Label, Link, Spinner, TextField } from "@heroui/react";
import { IconBrandApple, IconBrandDiscord, IconBrandDropbox, IconBrandFacebook, IconBrandFigma, IconBrandGithub, IconBrandGitlab, IconBrandGoogle, IconBrandLinkedin, IconBrandNotion, IconBrandPaypal, IconBrandReddit, IconBrandSlack, IconBrandTwitch, IconBrandWindows, IconBrandX, IconFingerprint, IconFingerprintOff, IconInfoCircle, IconLock, IconLogin2 } from "@tabler/icons-react";
import { AuthHeader, IdentityRow, OrSeparator } from "@components/auth-card";
import { CodeRequestFailure, CodeStep, sendSignInCode, useCodeCooldown } from "@components/auth-code-step";

type AuthPanelProps = {
	/** Where to go after signing in. Only same-origin paths are followed. */
	returnTo?: string;
	/** Optional admin notice from the deployment, shown above the email field. */
	loginHint?: string;
	/** Invitations: the code can only go to this address, so it is shown locked instead of as a field. */
	lockedEmail?: string;
	/** Replaces the default header on the first step (the invitation summary). */
	intro?: ReactNode;
	/** Divider label between `intro` and the sign-in methods. */
	introLabel?: string;
	/** Line above "Check your email" that keeps the context in view (the invitation). */
	codeLead?: ReactNode;
	/** Open on the code step: a code was just sent to `lockedEmail` at this time. */
	codeSentAt?: number;
	/**
	 * Called instead of navigating once signed in, for a page that signs in where it already is (an invitation): pushing
	 * the same URL keeps the page's state, so it would stay on this panel.
	 */
	onSignedIn?: () => Promise<void> | void;
};

const providerIcons: Partial<Record<string, ComponentType<{ size?: number; "aria-hidden"?: boolean | "true" }>>> = {
	apple: IconBrandApple,
	discord: IconBrandDiscord,
	dropbox: IconBrandDropbox,
	facebook: IconBrandFacebook,
	figma: IconBrandFigma,
	github: IconBrandGithub,
	gitlab: IconBrandGitlab,
	google: IconBrandGoogle,
	linkedin: IconBrandLinkedin,
	microsoft: IconBrandWindows,
	notion: IconBrandNotion,
	paypal: IconBrandPaypal,
	reddit: IconBrandReddit,
	slack: IconBrandSlack,
	twitch: IconBrandTwitch,
	twitter: IconBrandX,
};

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** A sent code stays usable this long, so going back to the email step can return to it. */
const codeLifetime = 5 * 60 * 1000;

function safeReturnTo(returnTo: string) {
	return returnTo.startsWith("/") && !returnTo.startsWith("//") && !returnTo.includes("\\") ? returnTo : "/";
}

function emailProblem(value: string) {
	return emailPattern.test(value.trim()) ? "" : "Enter a valid email address.";
}

/** The operator's terms and privacy policy, named before anybody hands over an address. Nothing shows unless they are set. */
function LegalNote({ termsUrl, privacyUrl }: { termsUrl?: string; privacyUrl?: string }) {
	if (!termsUrl && !privacyUrl) return null;

	const link = (href: string, label: string) => (
		<Link href={href} target='_blank' rel='noreferrer' className='text-foreground text-xs underline underline-offset-2'>
			{label}
		</Link>
	);

	return (
		<p className='text-muted text-center text-xs leading-5'>
			{termsUrl && <>By signing in you agree to the {link(termsUrl, "Terms")}. </>}
			{privacyUrl && <>How we handle your data: {link(privacyUrl, "Privacy Policy")}.</>}
		</p>
	);
}

/**
 * Sign-in in one card that changes in place: identify (email first, then
 * passkey and providers under "or"), then verify with the emailed code.
 * Better Auth does the work: email OTP, passkeys (also offered in the email
 * field's autofill) and the instance's OAuth providers.
 */
export function AuthPanel({ returnTo = "/", loginHint, lockedEmail, intro, introLabel = "or", codeLead, codeSentAt, onSignedIn }: AuthPanelProps) {
	const router = useRouter();

	const [view, setView] = useState<"identify" | "passkey" | "code">(codeSentAt ? "code" : "identify");
	const [email, setEmail] = useState(lockedEmail ?? "");
	const [emailError, setEmailError] = useState("");
	const [touched, setTouched] = useState(false);
	const [sentAt, setSentAt] = useState(codeSentAt ?? 0);
	const [sentTo, setSentTo] = useState(codeSentAt && lockedEmail ? lockedEmail : "");
	const [sending, setSending] = useState(false);
	const [provider, setProvider] = useState("");
	const [passkeyFailed, setPasskeyFailed] = useState(false);
	const [oauthProviders, setOauthProviders] = useState<string[]>([]);

	const passkeyAttempt = useRef(0);

	const cooldown = useCodeCooldown(email);
	const { captchaUrl, termsUrl, privacyUrl } = useInstanceLinks();

	const busy = sending || Boolean(provider);
	const destination = safeReturnTo(returnTo);
	const hint = loginHint?.trim();

	useEffect(() => {
		let active = true;
		api<{ oauthProviders?: string[] }>("/onboarding")
			.then((status) => {
				if (active) setOauthProviders(status.oauthProviders ?? []);
			})
			.catch(() => {
				// Providers are optional; email and passkeys still work.
			});

		return () => {
			active = false;
		};
	}, []);

	// Offer saved passkeys in the email field's autofill (conditional mediation) while the field is on screen.
	useEffect(() => {
		if (view !== "identify" || lockedEmail) return;
		let active = true;

		void (async () => {
			const available = await window.PublicKeyCredential?.isConditionalMediationAvailable?.().catch(() => false);
			if (!available || !active) return;
			const result = await authClient.signIn.passkey({ autoFill: true }).catch(() => null);
			if (!active || !result || result.error) return;
			router.push(destination);
			router.refresh();
		})();

		return () => {
			active = false;
		};
	}, [view, lockedEmail, destination, router]);

	async function finishSignIn() {
		if (onSignedIn) {
			await onSignedIn();
			router.refresh();

			return;
		}

		router.push(destination);
		router.refresh();
	}

	async function signInWithPasskey() {
		const attempt = ++passkeyAttempt.current;
		setPasskeyFailed(false);
		setView("passkey");
		const result = await authClient.signIn.passkey().catch(() => null);
		// A passkey confirmed after Cancel still signed the person in, so finish instead of ignoring it.
		if (result && !result.error) {
			await finishSignIn();

			return;
		}

		if (attempt !== passkeyAttempt.current) return;
		setPasskeyFailed(true);
		setView("identify");
	}

	async function signInWithProvider(name: string) {
		setProvider(name);
		try {
			const result = await authClient.signIn.social({ provider: name, callbackURL: new URL(destination, window.location.origin).href });
			if (result.error) throw Error();
		} catch {
			notify.failed("Could not sign in", { description: `Couldn't start ${oauthProviderNames[name as OAuthProvider] ?? name} sign-in. Try again.` });
			setProvider("");
		}
	}

	async function requestCode() {
		await sendSignInCode(email.trim(), captchaUrl);
		setSentAt(Date.now());
		setSentTo(email.trim().toLowerCase());
	}

	// Going back to check the address keeps the code already sent; only a different address needs a new one.
	const codeStillValid = !lockedEmail && Boolean(sentTo) && sentTo === email.trim().toLowerCase() && Date.now() - sentAt < codeLifetime;

	async function sendCode() {
		setSending(true);
		try {
			await requestCode();
			setPasskeyFailed(false);
			setView("code");
		} catch (cause) {
			// A rate limit shows as the countdown on the button; anything else is a failure.
			if (!(cause instanceof CodeRequestFailure && cause.rateLimited)) notify.failed("Could not sign in", { description: cause instanceof Error ? cause.message : undefined, retry: () => void sendCode() });
		} finally {
			setSending(false);
		}
	}

	function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const problem = lockedEmail ? "" : emailProblem(email);
		setTouched(true);
		setEmailError(problem);
		if (problem) return;
		if (codeStillValid) setView("code");
		else void sendCode();
	}

	// An invited address always gets its code, so the invitation flow can say so plainly.
	if (view === "code")
		return (
			<CodeStep
				email={email.trim()}
				sentAt={sentAt}
				lead={codeLead}
				description={lockedEmail ? "Enter the 6-digit code we sent to:" : undefined}
				footer={lockedEmail ? "Not in your inbox? Check spam, or search for “Payload Bay”." : undefined}
				onChangeEmail={
					lockedEmail
						? undefined
						: () => {
								setView("identify");
							}
				}
				onResend={requestCode}
				onVerified={async () => finishSignIn()}
			/>
		);

	if (view === "passkey")
		return (
			<>
				<Card.Header className='flex flex-col items-center gap-3 pt-2 text-center'>
					<span className='bg-accent-soft text-accent relative grid size-14 place-items-center rounded-full'>
						<IconFingerprint size={28} aria-hidden='true' />
						<span aria-hidden='true' className='border-accent absolute -inset-1.5 animate-spin rounded-full border-2 border-r-transparent border-b-transparent motion-reduce:animate-none' />
					</span>
					<h1 className='text-xl leading-7 font-semibold tracking-tight'>Waiting for your passkey</h1>
					<Card.Description className='max-w-72 text-sm'>Confirm with Touch ID, Windows Hello, your phone or a security key when your browser asks.</Card.Description>
				</Card.Header>
				<Card.Content>
					<Button
						fullWidth
						variant='tertiary'
						onPress={() => {
							passkeyAttempt.current++;
							setView("identify");
						}}
					>
						Cancel
					</Button>
				</Card.Content>
			</>
		);

	const PasskeyIcon = passkeyFailed ? IconFingerprintOff : IconFingerprint;

	return (
		<>
			{intro ?? <AuthHeader title='Sign in to Payload Bay' />}
			<Card.Content>
				{/* POST, so that a submit before the page's script has loaded doesn't put the address into the URL. */}
				<Form method='post' validationBehavior='aria' className='flex w-full flex-col items-stretch gap-4' onSubmit={submit}>
					{hint && !intro && (
						<Alert status='accent' role='note' aria-label='Sign-in information'>
							<Alert.Indicator>
								<IconInfoCircle size={18} aria-hidden='true' />
							</Alert.Indicator>
							<Alert.Content>
								<Alert.Description className='whitespace-pre-line wrap-anywhere'>{hint}</Alert.Description>
							</Alert.Content>
						</Alert>
					)}

					{intro && <OrSeparator label={introLabel} />}

					{lockedEmail ? (
						<IdentityRow email={lockedEmail} icon={<IconLock size={16} />} />
					) : (
						<TextField
							name='email'
							type='email'
							value={email}
							isInvalid={Boolean(emailError)}
							isReadOnly={sending}
							maxLength={254}
							autoFocus
							onChange={(next) => {
								setEmail(next);
								if (emailError) setEmailError("");
							}}
							onBlur={() => {
								if (touched) setEmailError(emailProblem(email));
							}}
						>
							<Label>Email address</Label>
							<Input variant='secondary' placeholder='you@company.com' autoComplete='email webauthn' />
							<div className='min-h-5'>
								<FieldError className='px-0 leading-5'>{emailError}</FieldError>
							</div>
						</TextField>
					)}

					<Button type='submit' fullWidth isPending={sending} isDisabled={Boolean(provider) || (cooldown > 0 && !codeStillValid)}>
						{sending && <Spinner size='sm' color='current' />}
						{sending ? "Sending code…" : codeStillValid ? "Enter the code" : cooldown > 0 ? `Send code in ${cooldown}s` : "Send sign-in code"}
					</Button>

					<LegalNote termsUrl={termsUrl} privacyUrl={privacyUrl} />

					{/* The invitation's address is fixed, so a passkey (which may belong to another account) is not offered there. */}
					{(!lockedEmail || oauthProviders.length > 0) && <OrSeparator />}

					<div className='flex flex-col gap-2'>
						{!lockedEmail && (
							<div className='flex flex-col gap-1'>
								<Button variant='secondary' fullWidth isDisabled={busy} onPress={() => void signInWithPasskey()}>
									<PasskeyIcon size={18} aria-hidden='true' />
									{passkeyFailed ? "Try passkey again" : "Sign in with a passkey"}
								</Button>
								<p aria-live='polite' className='text-muted min-h-4 text-xs leading-4'>
									{passkeyFailed ? "Passkey didn’t finish. Try again or use a code." : ""}
								</p>
							</div>
						)}
						<div className={oauthProviders.length >= 4 ? "grid grid-cols-1 gap-2 sm:grid-cols-2" : "flex flex-col gap-2"}>
							{oauthProviders.map((name) => {
								const ProviderIcon = providerIcons[name] ?? IconLogin2;

								return (
									<Button key={name} variant='secondary' fullWidth isDisabled={busy} isPending={provider === name} onPress={() => void signInWithProvider(name)}>
										{provider === name ? <Spinner size='sm' color='current' /> : <ProviderIcon size={18} aria-hidden='true' />}
										<span className='min-w-0 truncate'>Continue with {oauthProviderNames[name as OAuthProvider] ?? name}</span>
									</Button>
								);
							})}
						</div>
					</div>
				</Form>
			</Card.Content>
		</>
	);
}
