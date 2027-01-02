"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { Alert, Button, Card, FieldError, Form, Input, InputGroup, Label, Spinner, TextField, buttonVariants } from "@heroui/react";
import { IconAlertCircle, IconArrowRight, IconCircleCheck, IconDatabase, IconEye, IconEyeOff, IconMail, IconRefresh, IconUserCircle } from "@tabler/icons-react";
import { api, ApiFailure } from "@lib/api-client";
import { authClient } from "@lib/auth-client";
import { notify } from "@lib/feedback";
import { CopyableValue } from "@components/ui/copyable-value";
import { useInstanceState } from "@components/shell/auth-frame";
import { AuthCardSkeleton, AuthHeader, IdentityRow, StepMeter } from "@components/auth-card";
import { CodeRequestFailure, CodeStep, startCodeCooldown, useCodeCooldown } from "@components/auth-code-step";

/** What to check when setup can't reach a service. Plain words only: setting names belong in the docs. */
const SERVICE_CHECKS = [
	{ label: "Database", icon: IconDatabase },
	{ label: "Email", icon: IconMail },
];

const WRONG_SECRET = "This doesn't match the setup secret.";

const STEP_COUNT = 3;

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type SetupCheck = { state: "loading" } | { state: "unavailable"; reference?: string } | { state: "configured"; email?: string } | { state: "ready" };

async function checkSetup(): Promise<SetupCheck> {
	try {
		const result = await api<{ configured: boolean }>("/bootstrap");
		if (!result.configured) return { state: "ready" };
		const session = await authClient.getSession().catch(() => null);

		return { state: "configured", email: session?.data?.user.email };
	} catch (cause) {
		return { state: "unavailable", reference: cause instanceof ApiFailure ? cause.correlationId : undefined };
	}
}

/**
 * First-run setup in the sign-in card: setup secret → owner account → email
 * code. The code signs the owner in and finishes setup in one go.
 */
export function SetupPanel() {
	const router = useRouter();

	const [check, setCheck] = useState<SetupCheck>({ state: "loading" });
	const [retrying, setRetrying] = useState(false);
	const [stage, setStage] = useState<"secret" | "owner" | "code">("secret");
	const [secret, setSecret] = useState("");
	const [secretVisible, setSecretVisible] = useState(false);
	const [secretError, setSecretError] = useState("");
	const [name, setName] = useState("");
	const [nameError, setNameError] = useState("");
	const [email, setEmail] = useState("");
	const [emailError, setEmailError] = useState("");
	const [sending, setSending] = useState(false);
	const [sentAt, setSentAt] = useState(0);

	const cooldown = useCodeCooldown(email);

	useInstanceState(check.state === "unavailable" ? "unavailable" : check.state === "configured" ? "ready" : "pending");

	useEffect(() => {
		let active = true;
		void checkSetup().then((result) => {
			if (active) setCheck(result);
		});

		return () => {
			active = false;
		};
	}, []);

	async function retryCheck() {
		setRetrying(true);
		setCheck(await checkSetup());
		setRetrying(false);
	}

	function backToSecret() {
		setStage("secret");
		setSecretError(WRONG_SECRET);
	}

	/** Emails the owner a code. Throws `CodeRequestFailure` so the code step can report resend failures. */
	async function requestCode() {
		const address = email.trim();
		try {
			await api("/bootstrap", {
				method: "POST",
				json: {
					action: "request-code",
					secret,
					email: address,
					name: name.trim(),
				},
			});
		} catch (cause) {
			if (cause instanceof ApiFailure && cause.status === 429) {
				startCodeCooldown(address);
				throw new CodeRequestFailure("Wait a moment before requesting another code.", true);
			}

			throw cause;
		}

		startCodeCooldown(address);
		setSentAt(Date.now());
	}

	async function sendCode() {
		setSending(true);
		try {
			await requestCode();
			setStage("code");
		} catch (cause) {
			if (cause instanceof ApiFailure && cause.code === "invalid_setup_secret") backToSecret();
			else if (cause instanceof ApiFailure && cause.code === "already_configured") await retryCheck();
			else if (!(cause instanceof CodeRequestFailure && cause.rateLimited)) notify.failed("Couldn't send the code", { description: cause instanceof Error ? cause.message : undefined, retry: () => void sendCode() });
		} finally {
			setSending(false);
		}
	}

	async function finishSetup() {
		try {
			await api("/bootstrap", { method: "POST", json: { action: "complete", secret } });
		} catch (cause) {
			if (cause instanceof ApiFailure && cause.code === "invalid_setup_secret") backToSecret();
			else notify.failed("Couldn't finish setup", { description: cause instanceof Error ? cause.message : undefined, retry: () => void finishSetup().catch(() => {}) });
			throw cause;
		}

		setSecret("");
		notify.done("Payload Bay is set up", { description: `You're the instance owner of ${window.location.host}.` });
		router.push("/");
		router.refresh();
	}

	function submitSecret(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (!secret) {
			setSecretError("Paste the setup secret.");

			return;
		}

		setSecretError("");
		setStage("owner");
	}

	function submitOwner(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const nameProblem = name.trim() ? "" : "Enter your name.";
		const emailProblem = emailPattern.test(email.trim()) ? "" : "Enter a valid email address.";
		setNameError(nameProblem);
		setEmailError(emailProblem);
		if (!nameProblem && !emailProblem) void sendCode();
	}

	if (check.state === "loading") return <AuthCardSkeleton label='Checking setup…' />;

	if (check.state === "unavailable")
		return (
			<>
				<AuthHeader title='Setup can’t start yet' />
				<Card.Content className='flex flex-col gap-4'>
					<Alert status='danger'>
						<Alert.Indicator>
							<IconAlertCircle size={18} aria-hidden='true' />
						</Alert.Indicator>
						<Alert.Content className='min-w-0'>
							<Alert.Title>Check the server configuration</Alert.Title>
							<ul className='text-foreground/85 mt-1 flex flex-col gap-1.5 text-sm'>
								{SERVICE_CHECKS.map(({ label, icon: ServiceIcon }) => (
									<li key={label} className='flex min-w-0 items-start gap-2'>
										<ServiceIcon size={15} aria-hidden='true' className='text-muted mt-0.5 shrink-0' />
										<span className='min-w-0 font-medium'>{label}</span>
									</li>
								))}
							</ul>
						</Alert.Content>
					</Alert>
					<Button variant='secondary' fullWidth isPending={retrying} onPress={() => void retryCheck()}>
						{retrying ? <Spinner size='sm' color='current' /> : <IconRefresh size={18} aria-hidden='true' />}
						Try again
					</Button>
					{check.reference && (
						<div className='text-muted flex min-w-0 items-center gap-1.5 text-xs'>
							<span className='shrink-0'>Reference</span>
							<CopyableValue value={check.reference} label='Reference' tail={6} />
						</div>
					)}
				</Card.Content>
			</>
		);

	if (check.state === "configured")
		return (
			<>
				<AuthHeader icon={<IconCircleCheck size={24} aria-hidden='true' />} iconTone='success' title='Payload Bay is already set up' description={check.email ? "You’re signed in." : "Sign in to continue."} />
				<Card.Content className='flex flex-col gap-4'>
					{check.email && <IdentityRow email={check.email} icon={<IconUserCircle size={16} />} />}
					<Link href={check.email ? "/" : "/login"} className={buttonVariants({ variant: "primary", fullWidth: true })}>
						{check.email ? "Go to Overview" : "Sign in"}
						<IconArrowRight size={18} aria-hidden='true' />
					</Link>
				</Card.Content>
			</>
		);

	if (stage === "code") return <CodeStep email={email.trim()} sentAt={sentAt} lead={<StepMeter step={3} total={STEP_COUNT} label='Verify email' />} label='Verification code' description='Enter the 6-digit code we sent to:' footer='Not in your inbox? Check spam.' submitLabel='Finish setup' pendingLabel='Setting up Payload Bay…' onChangeEmail={() => setStage("owner")} onResend={requestCode} onVerified={finishSetup} />;

	if (stage === "owner")
		return (
			<>
				<AuthHeader lead={<StepMeter step={2} total={STEP_COUNT} label='Owner account' />} title='Create your owner account' />
				<Card.Content>
					<Form method='post' validationBehavior='aria' className='flex w-full flex-col items-stretch gap-4' onSubmit={submitOwner}>
						<TextField
							name='name'
							value={name}
							isInvalid={Boolean(nameError)}
							isReadOnly={sending}
							maxLength={100}
							autoFocus
							onChange={(next) => {
								setName(next);
								setNameError("");
							}}
						>
							<Label>Your name</Label>
							<Input variant='secondary' autoComplete='name' />
							<div className='min-h-5'>
								<FieldError className='px-0 leading-5'>{nameError}</FieldError>
							</div>
						</TextField>
						<TextField
							name='email'
							type='email'
							value={email}
							isInvalid={Boolean(emailError)}
							isReadOnly={sending}
							maxLength={254}
							onChange={(next) => {
								setEmail(next);
								setEmailError("");
							}}
						>
							<Label>Email address</Label>
							<Input variant='secondary' placeholder='you@company.com' autoComplete='email' />
							<div className='min-h-5'>
								<FieldError className='px-0 leading-5'>{emailError}</FieldError>
							</div>
						</TextField>
						<Button type='submit' fullWidth isPending={sending} isDisabled={cooldown > 0}>
							{sending && <Spinner size='sm' color='current' />}
							{sending ? "Sending code…" : cooldown > 0 ? `Send code in ${cooldown}s` : "Send verification code"}
						</Button>
						<Button size='sm' variant='ghost' className='self-center' isDisabled={sending} onPress={() => setStage("secret")}>
							Back
						</Button>
					</Form>
				</Card.Content>
			</>
		);

	return (
		<>
			<AuthHeader lead={<StepMeter step={1} total={STEP_COUNT} label='Setup secret' />} title='Set up Payload Bay' />
			<Card.Content>
				<Form method='post' validationBehavior='aria' className='flex w-full flex-col items-stretch gap-4' onSubmit={submitSecret}>
					<TextField
						name='setup-secret'
						type={secretVisible ? "text" : "password"}
						value={secret}
						isInvalid={Boolean(secretError)}
						maxLength={512}
						autoFocus
						onChange={(next) => {
							setSecret(next);
							setSecretError("");
						}}
						onFocus={(event) => {
							if (secretError && event.target instanceof HTMLInputElement) event.target.select();
						}}
					>
						<Label>Setup secret</Label>
						<InputGroup variant='secondary' fullWidth>
							<InputGroup.Input placeholder='Paste the secret' autoComplete='off' spellCheck={false} data-1p-ignore data-lpignore='true' data-bwignore />
							<InputGroup.Suffix className='pr-1'>
								<Button isIconOnly size='sm' variant='ghost' aria-label={secretVisible ? "Hide setup secret" : "Show setup secret"} onPress={() => setSecretVisible((visible) => !visible)}>
									{secretVisible ? <IconEyeOff size={16} aria-hidden='true' /> : <IconEye size={16} aria-hidden='true' />}
								</Button>
							</InputGroup.Suffix>
						</InputGroup>
						<div className='min-h-5'>
							<FieldError className='px-0 leading-5'>{secretError}</FieldError>
						</div>
					</TextField>
					<Button type='submit' fullWidth>
						Continue
					</Button>
				</Form>
			</Card.Content>
		</>
	);
}
