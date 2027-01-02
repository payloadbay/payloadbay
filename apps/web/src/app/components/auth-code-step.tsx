"use client";

import { LOGIN_CODE_COOLDOWN_SECONDS } from "@contracts/auth";
import { solveCaptcha } from "@lib/captcha";
import { notify } from "@lib/feedback";
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from "react";
import { Button, Card, Form, InputOTP, Label, REGEXP_ONLY_DIGITS, Spinner } from "@heroui/react";
import { IconAlertCircle, IconCircleCheck, IconClockX, IconLock, IconMailForward } from "@tabler/icons-react";
import { AuthHeader, IdentityRow } from "@components/auth-card";

/** Codes from Better Auth's email OTP plugin stay valid this long (see `auth-runtime.ts`). */
export const CODE_LIFETIME_SECONDS = 300;

/** Pause after the 6th digit before the code submits itself, so the last digit is visible and a click on "Sign in" still wins. */
const AUTO_SUBMIT_DELAY_MS = 400;

const COOLDOWN_EVENT = "payloadbay:login-code-cooldown";

const cooldowns = new Map<string, number>();

function cooldownKey(email: string) {
	return "payloadbay:login-code-cooldown:" + email.trim().toLowerCase();
}

function remainingCooldown(key: string) {
	let until = cooldowns.get(key) ?? 0;
	try {
		until = Math.max(until, Number(sessionStorage.getItem(key)) || 0);
	} catch {
		// Browser storage can be unavailable in a restricted browsing context.
	}

	return Math.max(0, Math.ceil((until - Date.now()) / 1000));
}

function subscribeCooldown(onChange: () => void) {
	const timer = setInterval(onChange, 1000);
	window.addEventListener("storage", onChange);
	window.addEventListener(COOLDOWN_EVENT, onChange);

	return () => {
		clearInterval(timer);
		window.removeEventListener("storage", onChange);
		window.removeEventListener(COOLDOWN_EVENT, onChange);
	};
}

/** Starts the resend cooldown for one address. It survives a reload within the tab; the server enforces the real limit. */
export function startCodeCooldown(email: string, seconds: number = LOGIN_CODE_COOLDOWN_SECONDS) {
	const key = cooldownKey(email);
	const until = Date.now() + seconds * 1000;
	cooldowns.set(key, until);
	try {
		sessionStorage.setItem(key, String(until));
	} catch {
		// The in-memory countdown still works; the server enforces the limit.
	}

	window.dispatchEvent(new Event(COOLDOWN_EVENT));
}

/** Seconds until another code may be requested for this address (0 when it may). */
export function useCodeCooldown(email: string) {
	const key = cooldownKey(email);

	return useSyncExternalStore(
		subscribeCooldown,
		() => remainingCooldown(key),
		() => 0,
	);
}

/** A code request the server refused for now; `rateLimited` means the cooldown already explains it. */
export class CodeRequestFailure extends Error {
	constructor(
		message: string,
		public readonly rateLimited: boolean = false,
	) {
		super(message);
	}
}

/** Emails a sign-in code through Better Auth and starts the cooldown (the server's Retry-After when it sends one). */
export async function sendSignInCode(email: string, captchaUrl?: string) {
	let captcha: string | undefined;
	try {
		if (captchaUrl) captcha = await solveCaptcha(captchaUrl);
	} catch {
		throw new CodeRequestFailure("The security check didn't finish. Check your connection, then try again.");
	}

	const response = await fetch("/api/auth/email-otp/send-verification-otp", {
		method: "POST",
		credentials: "same-origin",
		headers: { "content-type": "application/json", ...(captcha && { "x-captcha-token": captcha }) },
		body: JSON.stringify({ email, type: "sign-in" }),
	});
	if (response.status === 429) {
		const seconds = Number(response.headers.get("Retry-After"));
		startCodeCooldown(email, Number.isFinite(seconds) && seconds > 0 ? seconds : LOGIN_CODE_COOLDOWN_SECONDS);
		throw new CodeRequestFailure("Wait a moment before requesting another code.", true);
	}

	if (!response.ok) throw new CodeRequestFailure("We couldn't send the code. Try again in a moment.");
	startCodeCooldown(email);
}

type CodeCheck = { result: "ok" | "invalid" | "expired" } | { result: "limited"; seconds: number };

/** How long to wait after too many attempts when the server does not say. */
const ATTEMPT_PAUSE_SECONDS = 30;

/** Signs in with an emailed code. Wrong and expired codes are answers, not failures; anything else throws. */
async function verifySignInCode(email: string, otp: string): Promise<CodeCheck> {
	const response = await fetch("/api/auth/sign-in/email-otp", {
		method: "POST",
		credentials: "same-origin",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ email, otp }),
	});
	if (response.ok) return { result: "ok" };
	if (response.status === 429) {
		const seconds = Number(response.headers.get("Retry-After"));

		return { result: "limited", seconds: Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : ATTEMPT_PAUSE_SECONDS };
	}

	const body = (await response.json().catch(() => null)) as { code?: string } | null;
	if (body?.code === "OTP_EXPIRED" || body?.code === "TOO_MANY_ATTEMPTS") return { result: "expired" };
	if (response.status >= 400 && response.status < 500) return { result: "invalid" };
	throw Error("Sign-in is unavailable right now. Try again in a moment.");
}

type CodeStepProps = {
	email: string;
	/** When the current code was sent (ms), for the 5-minute expiry. */
	sentAt: number;
	/** A line above the title (setup step meter, invitation context). */
	lead?: ReactNode;
	label?: string;
	submitLabel?: string;
	pendingLabel?: string;
	/** Omit to lock the address (invitations): the row shows a lock instead of "Change". */
	onChangeEmail?: () => void;
	/** The line above the code field; defaults to wording that doesn't promise an email for unknown addresses. */
	description?: string;
	/** The tip in the card footer. */
	footer?: string;
	/** Sends a fresh code and updates `sentAt`; throws on failure. */
	onResend: () => Promise<void>;
	/** Runs once the code signed the user in: finish setup, navigate. Report its own failures, then throw to unlock the form. */
	onVerified: () => Promise<void>;
};

/**
 * The approved code step: the address with "Change", a 3–3 code that submits
 * itself, inline wrong/expired messages, a quiet resend link with a cooldown and
 * the spam tip in the footer.
 */
export function CodeStep({ email, sentAt, lead, label = "Sign-in code", submitLabel = "Sign in", pendingLabel = "Signing in…", description = "If this address can sign in here, a 6-digit code is on its way to:", footer = "No email? Check spam. If this instance is by invitation only, ask an admin for one.", onChangeEmail, onResend, onVerified }: CodeStepProps) {
	const [otp, setOtp] = useState("");
	const [state, setState] = useState<"idle" | "verifying" | "invalid" | "expired">("idle");
	const [resending, setResending] = useState(false);
	const [resent, setResent] = useState(false);
	const [now, setNow] = useState(() => Date.now());
	const [pausedUntil, setPausedUntil] = useState(0);
	const [tick, setTick] = useState(() => Date.now());

	const input = useRef<HTMLInputElement>(null);
	const autoSubmit = useRef<number | undefined>(undefined);
	const verifying = useRef(false);

	const cooldown = useCodeCooldown(email);

	const remaining = Math.max(0, sentAt + CODE_LIFETIME_SECONDS * 1000 - now);
	const expired = state === "expired" || remaining === 0;
	const busy = state === "verifying" || resending;

	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), 15_000);

		return () => clearInterval(timer);
	}, []);

	useEffect(() => () => window.clearTimeout(autoSubmit.current), []);

	// After too many attempts, count down to the moment the code may be tried again.
	useEffect(() => {
		if (pausedUntil <= tick) return;
		const timer = setInterval(() => setTick(Date.now()), 1000);

		return () => clearInterval(timer);
	}, [pausedUntil, tick]);

	const pause = Math.max(0, Math.ceil((pausedUntil - tick) / 1000));

	async function verify(value: string) {
		window.clearTimeout(autoSubmit.current);
		if (verifying.current || value.length !== 6 || pausedUntil > Date.now()) return;
		verifying.current = true;
		setState("verifying");
		setResent(false);
		try {
			const check = await verifySignInCode(email, value);
			if (check.result === "limited") {
				// Too many tries: keep the typed code and count down instead of calling the service broken.
				setState("idle");
				setPausedUntil(Date.now() + check.seconds * 1000);
				setTick(Date.now());

				return;
			}

			const result = check.result;
			if (result === "ok") {
				try {
					await onVerified();
				} catch {
					setState("idle");
				}

				return;
			}

			setState(result === "expired" || Date.now() > sentAt + CODE_LIFETIME_SECONDS * 1000 ? "expired" : "invalid");
			window.setTimeout(() => {
				input.current?.focus();
				input.current?.setSelectionRange(0, value.length);
			});
		} catch (cause) {
			setState("idle");
			notify.failed("Could not sign in", { description: cause instanceof Error ? cause.message : undefined, retry: () => void verify(value) });
		} finally {
			verifying.current = false;
		}
	}

	async function resend() {
		setResending(true);
		try {
			await onResend();
			setOtp("");
			setState("idle");
			setResent(true);
			setNow(Date.now());
			window.setTimeout(() => input.current?.focus());
		} catch (cause) {
			if (!(cause instanceof CodeRequestFailure && cause.rateLimited)) notify.failed("Couldn't send a new code", { description: cause instanceof Error ? cause.message : undefined, retry: () => void resend() });
		} finally {
			setResending(false);
		}
	}

	function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (expired) void resend();
		else void verify(otp);
	}

	const minutesLeft = Math.max(1, Math.ceil(remaining / 60_000));

	return (
		<>
			<AuthHeader lead={lead} title='Check your email' description={description} />
			<Card.Content>
				<Form method='post' validationBehavior='aria' className='flex w-full flex-col items-stretch gap-4' onSubmit={submit}>
					<IdentityRow
						email={email}
						icon={onChangeEmail ? undefined : <IconLock size={16} />}
						disabled={busy}
						action={
							onChangeEmail && (
								<Button size='sm' variant='ghost' aria-label='Change email' isDisabled={busy} className='h-7 shrink-0' onPress={onChangeEmail}>
									Change
								</Button>
							)
						}
					/>

					<div className='flex flex-col gap-2.5'>
						<div className='flex items-baseline justify-between gap-3'>
							<Label htmlFor='sign-in-code'>{label}</Label>
							<span className={expired ? "text-danger text-xs" : "text-muted text-xs tabular-nums"}>{expired ? "Expired" : `Expires in ${minutesLeft} min`}</span>
						</div>
						<InputOTP
							ref={input}
							id='sign-in-code'
							name='otp'
							aria-label={label}
							value={otp}
							onChange={(next) => {
								setOtp(next);
								if (state === "invalid") setState("idle");
								if (next.length < 6) window.clearTimeout(autoSubmit.current);
							}}
							onComplete={(value: string) => {
								if (expired) return;
								window.clearTimeout(autoSubmit.current);
								autoSubmit.current = window.setTimeout(() => void verify(value), AUTO_SUBMIT_DELAY_MS);
							}}
							maxLength={6}
							pasteTransformer={(text) => text.replace(/\D/g, "")}
							pattern={REGEXP_ONLY_DIGITS}
							variant='secondary'
							autoComplete='one-time-code'
							autoFocus
							isDisabled={busy}
							isInvalid={state === "invalid" || state === "expired"}
							className='w-full'
						>
							<InputOTP.Group className='flex-1'>
								<InputOTP.Slot index={0} className='h-12' />
								<InputOTP.Slot index={1} className='h-12' />
								<InputOTP.Slot index={2} className='h-12' />
							</InputOTP.Group>
							<InputOTP.Separator aria-hidden='true' className='bg-muted h-0.5 w-3 shrink-0 rounded-full' />
							<InputOTP.Group className='flex-1'>
								<InputOTP.Slot index={3} className='h-12' />
								<InputOTP.Slot index={4} className='h-12' />
								<InputOTP.Slot index={5} className='h-12' />
							</InputOTP.Group>
						</InputOTP>
						<div className='min-h-4 text-xs leading-4'>
							{state === "invalid" && !expired && (
								<p role='alert' className='text-danger flex items-start gap-1.5'>
									<IconAlertCircle size={15} aria-hidden='true' className='mt-px shrink-0' />
									That code doesn&apos;t match. Use the code from the most recent email.
								</p>
							)}
							{expired && (
								<p role='alert' className='text-danger flex items-start gap-1.5'>
									<IconClockX size={15} aria-hidden='true' className='mt-px shrink-0' />
									This code has expired. Codes last 5 minutes.
								</p>
							)}
							{pause > 0 && !expired && (
								<p role='alert' className='text-danger flex items-start gap-1.5'>
									<IconAlertCircle size={15} aria-hidden='true' className='mt-px shrink-0' />
									Too many attempts. Try again in {pause}s.
								</p>
							)}
							{resent && state === "idle" && !expired && pause === 0 && (
								<p className='text-success flex items-start gap-1.5'>
									<IconCircleCheck size={15} aria-hidden='true' className='mt-px shrink-0' />
									New code sent. Earlier codes no longer work.
								</p>
							)}
						</div>
					</div>

					{expired ? (
						<Button type='submit' fullWidth isPending={resending} isDisabled={cooldown > 0}>
							{resending ? <Spinner size='sm' color='current' /> : <IconMailForward size={18} aria-hidden='true' />}
							{resending ? "Sending code…" : cooldown > 0 ? `Send a new code in ${cooldown}s` : "Send a new code"}
						</Button>
					) : (
						<>
							<Button type='submit' fullWidth isPending={state === "verifying"} isDisabled={otp.length !== 6 || resending || pause > 0}>
								{state === "verifying" && <Spinner size='sm' color='current' />}
								{state === "verifying" ? pendingLabel : pause > 0 ? `Try again in ${pause}s` : submitLabel}
							</Button>
							<div className='text-muted flex items-center justify-center gap-1 text-[0.8125rem]'>
								<span>Didn&apos;t get it?</span>
								{/* While waiting, the countdown is plain readable text; it becomes a link only once it can be used. */}
								{cooldown > 0 ? (
									<span className='px-1.5 tabular-nums'>Resend in {cooldown}s</span>
								) : (
									<Button size='sm' variant='ghost' className='text-accent h-7 px-1.5 text-[0.8125rem]' isDisabled={busy} onPress={() => void resend()}>
										Resend code
									</Button>
								)}
								<span className='sr-only' aria-live='polite'>
									{cooldown > 0 ? "" : "You can request a new code now."}
								</span>
							</div>
						</>
					)}
				</Form>
			</Card.Content>
			<Card.Footer className='border-separator text-muted justify-center border-t pt-4 text-center text-xs'>{footer}</Card.Footer>
		</>
	);
}
