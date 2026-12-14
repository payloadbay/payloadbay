"use client";

import { formatDate, pluralize } from "@lib/format";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useEffect, useCallback, type ReactNode } from "react";
import { AlertDialog, Avatar, Button, Card, Chip, FieldError, Form, Input, Label, Modal, Skeleton, Switch, TextField } from "@heroui/react";
import { PlainInput } from "@components/ui/plain-input";
import { IconChevronRight, IconDevices, IconFingerprint, IconKey, IconLogin, IconLogout, IconMail, IconPlus } from "@tabler/icons-react";
import { Page } from "@components/ui/page-header";
import { ErrorState } from "@components/ui/page-state";
import { CopyableValue } from "@components/ui/copyable-value";
import { RowMenu } from "@components/ui/row-menu";
import { ConfirmDialog } from "@components/ui/confirm-dialog";
import { ProblemAlert } from "@components/ui/problem-alert";
import { DialogFooter } from "@components/ui/dialog-form";
import { useSingleKeyShortcuts } from "@components/ui/use-shortcuts";
import { authClient } from "@lib/auth-client";
import { api } from "@lib/api-client";
import { oauthProviderNames, type OAuthProvider } from "@contracts/oauth";
import { useDashboard } from "@components/shell/dashboard-context";
import { notify } from "@lib/feedback";
import { resetApiCache } from "@lib/use-api-resource";

type Passkey = { id: string; name?: string | null; createdAt?: Date | string | null };

type TokenMetadata = { id: string; expires_at: string; revoked_at: string | null };

function initialsOf(name: string) {
	const parts = name.trim().split(/\s+/).filter(Boolean);

	return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? (parts.at(-1)?.[0] ?? "") : "")).toUpperCase() || "?";
}

/** A settings topic: label column on the left, one card on the right; stacked on phones. */
function SettingsGroup({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
	return (
		<section className='grid min-w-0 items-start gap-3 lg:grid-cols-[minmax(0,14.5rem)_minmax(0,1fr)] lg:gap-6'>
			<div className='min-w-0'>
				<h2 className='text-[0.9375rem] font-semibold'>{title}</h2>
				{description && <p className='text-muted mt-0.5 text-[0.8125rem]'>{description}</p>}
			</div>
			<Card className='min-w-0 p-0'>
				<Card.Content className='divide-separator flex min-w-0 flex-col divide-y'>{children}</Card.Content>
			</Card>
		</section>
	);
}

/** One row inside a settings card: icon, title, one supporting line, and a trailing control. */
type SettingsRowProps = {
	icon?: ReactNode;
	title: ReactNode;
	detail?: ReactNode;
	children?: ReactNode;
	nested?: boolean;
};

function SettingsRow({ icon, title, detail, children, nested = false }: SettingsRowProps) {
	return (
		<div className={`flex min-h-16 min-w-0 flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 ${nested ? "bg-surface-secondary/50 pl-8 sm:pl-14" : ""}`}>
			{icon && <span className={`bg-surface-secondary text-muted flex shrink-0 items-center justify-center rounded-xl ${nested ? "size-7 [&>svg]:size-4" : "size-9 [&>svg]:size-5"}`}>{icon}</span>}
			<div className='flex min-w-0 flex-[1_1_9rem] flex-col'>
				<span className='truncate text-sm font-medium'>{title}</span>
				{detail && <span className='text-muted truncate text-xs'>{detail}</span>}
			</div>
			{children && <div className='ml-auto flex shrink-0 items-center gap-2'>{children}</div>}
		</div>
	);
}

/** A label + value line inside the Profile card. */
function FieldRow({ label, children }: { label: string; children: ReactNode }) {
	return (
		<div className='grid min-w-0 gap-1 px-4 py-4 sm:grid-cols-[8rem_minmax(0,1fr)] sm:items-center sm:gap-4'>
			<span className='text-muted text-sm'>{label}</span>
			<div className='min-w-0'>{children}</div>
		</div>
	);
}

export default function AccountPage() {
	const { me, reload } = useDashboard();
	const router = useRouter();

	const [passkeys, setPasskeys] = useState<Passkey[]>([]);
	const [loadingKeys, setLoadingKeys] = useState(true);
	const [keysUnavailable, setKeysUnavailable] = useState(false);
	const [addingPasskey, setAddingPasskey] = useState(false);
	const [passkeyName, setPasskeyName] = useState("");
	const [passkeyBusy, setPasskeyBusy] = useState(false);
	const [removingPasskey, setRemovingPasskey] = useState<Passkey | null>(null);

	const [name, setName] = useState(me.user.name);
	const [nameError, setNameError] = useState("");
	const [savingName, setSavingName] = useState(false);

	const [providers, setProviders] = useState<string[]>([]);
	const [accounts, setAccounts] = useState<{ id: string; providerId: string }[]>([]);
	const [loadingProviders, setLoadingProviders] = useState(true);
	const [providersUnavailable, setProvidersUnavailable] = useState(false);
	const [providerRetry, setProviderRetry] = useState(0);
	const [providerNeedsLogin, setProviderNeedsLogin] = useState(false);
	const [connecting, setConnecting] = useState<string | null>(null);
	const [disconnecting, setDisconnecting] = useState<{ id: string; label: string } | null>(null);

	const [singleKey, setSingleKey] = useSingleKeyShortcuts();

	const [activeKeyCount, setActiveKeyCount] = useState<number | null>(null);

	const [signingOut, setSigningOut] = useState<"others" | "everywhere" | null>(null);
	const [signOutBusy, setSignOutBusy] = useState(false);

	const loadPasskeys = useCallback(async () => {
		const result = await authClient.passkey.listUserPasskeys();
		if (result.error) throw Error(result.error.message ?? "Could not load passkeys");

		return result.data ?? [];
	}, []);

	useEffect(() => {
		let active = true;
		loadPasskeys()
			.then((keys) => {
				if (active) setPasskeys(keys);
			})
			.catch(() => {
				if (active) setKeysUnavailable(true);
			})
			.finally(() => {
				if (active) setLoadingKeys(false);
			});

		return () => {
			active = false;
		};
	}, [loadPasskeys]);

	useEffect(() => {
		let active = true;
		Promise.all([api<{ oauthProviders?: string[] }>("/onboarding"), authClient.listAccounts()])
			.then(([status, result]) => {
				if (result.error) throw Error(result.error.message ?? "Could not load sign-in methods");
				if (active) {
					setProviders(status.oauthProviders ?? []);
					setAccounts(result.data ?? []);
					setProvidersUnavailable(false);
				}
			})
			.catch(() => {
				if (active) setProvidersUnavailable(true);
			})
			.finally(() => {
				if (active) setLoadingProviders(false);
			});

		return () => {
			active = false;
		};
	}, [providerRetry]);

	useEffect(() => {
		let active = true;
		api<TokenMetadata[]>(`/tokens?${new URLSearchParams({ scopeType: "personal", scopeId: me.instanceId })}`)
			.then((keys) => {
				if (active) setActiveKeyCount(keys.filter((key) => !key.revoked_at && new Date(key.expires_at).getTime() > Date.now()).length);
			})
			.catch(() => {
				// The row still links to the keys page, which explains a failed load itself.
			});

		return () => {
			active = false;
		};
	}, [me.instanceId]);

	function retryPasskeys() {
		setLoadingKeys(true);
		loadPasskeys()
			.then(
				(keys) => {
					setPasskeys(keys);
					setKeysUnavailable(false);
				},
				() => setKeysUnavailable(true),
			)
			.finally(() => setLoadingKeys(false));
	}

	function retryProviders() {
		setLoadingProviders(true);
		setProviderRetry((value) => value + 1);
	}

	async function connectProvider(provider: string) {
		setConnecting(provider);
		try {
			if (providerNeedsLogin) {
				const signedOut = await authClient.signOut();
				if (signedOut.error) throw Error(signedOut.error.message ?? "Could not restart sign-in");
				resetApiCache();
				router.push("/login?returnTo=/account");

				return;
			}

			const result = await authClient.linkSocial({ provider, callbackURL: new URL("/account", window.location.origin).href });
			if (result.error) {
				if (result.error.status === 401) setProviderNeedsLogin(true);
				throw Error(result.error.message ?? "Could not connect the sign-in method");
			}
		} catch (cause) {
			notify.failed(`Couldn't connect ${oauthProviderNames[provider as OAuthProvider] ?? provider}`, { description: cause instanceof Error ? cause.message : undefined });
		} finally {
			setConnecting(null);
		}
	}

	async function disconnectProvider(id: string, label: string) {
		try {
			const result = await authClient.unlinkAccount({ accountId: id });
			if (result.error) throw Error(result.error.message ?? "Could not disconnect the sign-in method");
			retryProviders();
		} catch (cause) {
			notify.failed(`Couldn't disconnect ${label}`, { description: cause instanceof Error ? cause.message : undefined });
			throw cause;
		}
	}

	async function addPasskey() {
		setPasskeyBusy(true);
		try {
			const result = await authClient.passkey.addPasskey({ name: passkeyName.trim() || "My passkey" });
			if (result.error) throw Error(result.error.message ?? "Passkey registration was not completed");
			setPasskeys(await loadPasskeys());
			setKeysUnavailable(false);
			await reload();
			setAddingPasskey(false);
			setPasskeyName("");
		} catch (cause) {
			notify.failed("Couldn't add the passkey", { description: cause instanceof Error ? cause.message : undefined, retry: () => void addPasskey() });
		} finally {
			setPasskeyBusy(false);
		}
	}

	async function removePasskey(passkey: Passkey) {
		try {
			const result = await authClient.passkey.deletePasskey({ id: passkey.id });
			if (result.error) throw Error(result.error.message ?? "Could not remove passkey");
			setPasskeys(await loadPasskeys());
		} catch (cause) {
			notify.failed("Couldn't remove the passkey", { description: cause instanceof Error ? cause.message : undefined });
			throw cause;
		}
	}

	async function saveName() {
		const trimmed = name.trim();
		if (!trimmed) {
			setNameError("Enter a display name.");

			return;
		}

		setSavingName(true);
		setNameError("");
		try {
			const result = await fetch("/api/auth/update-user", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: trimmed }) });
			if (!result.ok) throw Error("Your name could not be saved.");
			await reload();
		} catch (cause) {
			notify.failed("Couldn't save your display name", { description: cause instanceof Error ? cause.message : undefined, retry: () => void saveName() });
		} finally {
			setSavingName(false);
		}
	}

	async function confirmSignOut() {
		if (!signingOut) return;
		setSignOutBusy(true);
		try {
			const result = signingOut === "others" ? await authClient.revokeOtherSessions() : await authClient.revokeSessions();
			if (result.error) throw Error();
			if (signingOut === "everywhere") {
				resetApiCache();
				router.replace("/login");
				router.refresh();

				return;
			}

			setSigningOut(null);
			notify.done("Signed out of other devices", { description: "You're still signed in here." });
		} catch {
			notify.failed(signingOut === "everywhere" ? "Couldn't sign out everywhere" : "Couldn't sign out other devices", { description: "You're still signed in on your devices.", retry: () => void confirmSignOut() });
		} finally {
			setSignOutBusy(false);
		}
	}

	const signInProviders = [...new Set([...providers, ...accounts.map((account) => account.providerId)])].filter((provider) => Object.hasOwn(oauthProviderNames, provider));

	const lastRequiredPasskey = Boolean(me.passkeyRequired) && passkeys.length <= 1;

	const nameChanged = name.trim() !== me.user.name;

	return (
		<Page className='max-w-5xl' title='Account settings'>
			{me.passkeyEnrollmentRequired && <ProblemAlert status='warning' title='Your organization requires a passkey' cause='Add one to access its resources.' action={{ label: "Add passkey", onPress: () => setAddingPasskey(true) }} />}

			<SettingsGroup title='Profile' description='How you appear to other members.'>
				<FieldRow label='Display name'>
					<Form
						className='flex min-w-0 items-start gap-3'
						onSubmit={(event) => {
							event.preventDefault();
							void saveName();
						}}
					>
						<Avatar size='sm' className='mt-1 shrink-0'>
							<Avatar.Fallback>{initialsOf(me.user.name)}</Avatar.Fallback>
						</Avatar>
						<TextField
							aria-label='Display name'
							name='name'
							value={name}
							onChange={(value) => {
								setName(value);
								setNameError("");
							}}
							maxLength={100}
							isDisabled={savingName}
							isInvalid={Boolean(nameError)}
							className='min-w-0 flex-1'
						>
							<Input variant='secondary' autoComplete='name' />
							<FieldError>{nameError}</FieldError>
						</TextField>
						<Button type='submit' variant='secondary' isPending={savingName} isDisabled={savingName || !nameChanged}>
							Save
						</Button>
					</Form>
				</FieldRow>
				<FieldRow label='Email'>
					<p className='truncate text-sm'>{me.user.email}</p>
					<p className='text-muted text-xs'>Sign-in codes are sent to this address.</p>
				</FieldRow>
				<FieldRow label='User ID'>
					<CopyableValue value={me.user.id} label='User ID' tail={6} className='max-w-80' />
				</FieldRow>
			</SettingsGroup>

			<SettingsGroup title='Preferences'>
				<SettingsRow title='Single-key shortcuts'>
					<Switch aria-label='Single-key shortcuts' isSelected={singleKey} onChange={setSingleKey}>
						<Switch.Content>
							<Switch.Control>
								<Switch.Thumb />
							</Switch.Control>
						</Switch.Content>
					</Switch>
				</SettingsRow>
			</SettingsGroup>

			<SettingsGroup title='Sign-in methods' description='Ways you can sign in to Payload Bay.'>
				<SettingsRow icon={<IconMail />} title='Email code' detail={me.user.email}>
					<Chip size='sm' variant='soft'>
						Always on
					</Chip>
				</SettingsRow>
				<SettingsRow icon={<IconFingerprint />} title='Passkeys' detail={loadingKeys ? "Loading…" : keysUnavailable ? "Couldn't load your passkeys" : passkeys.length ? pluralize(passkeys.length, "passkey") : "No passkeys registered yet."}>
					<Button size='sm' variant='secondary' onPress={() => setAddingPasskey(true)} isDisabled={loadingKeys}>
						<IconPlus size={16} aria-hidden='true' />
						Add passkey
					</Button>
				</SettingsRow>
				{loadingKeys ? (
					<div className='px-4 py-3' role='status' aria-label='Loading passkeys…'>
						<Skeleton className='h-8 w-full rounded-lg' />
					</div>
				) : keysUnavailable ? (
					<ErrorState title='Passkeys could not be loaded.' retryLabel='Retry loading passkeys' onRetry={retryPasskeys} />
				) : passkeys.length ? (
					<ul aria-label='Your passkeys' className='divide-separator flex flex-col divide-y'>
						{passkeys.map((key) => {
							const label = key.name || "Unnamed passkey";

							return (
								<li key={key.id}>
									<SettingsRow nested icon={<IconKey />} title={label} detail={key.createdAt ? `Added ${formatDate(key.createdAt)}` : undefined}>
										<RowMenu
											label={"Actions for " + label}
											items={[
												{
													id: "remove",
													label: "Remove passkey",
													danger: true,
													isDisabled: lastRequiredPasskey,
													description: lastRequiredPasskey ? "Your organization requires a passkey" : undefined,
													onAction: () => setRemovingPasskey(key),
												},
											]}
										/>
									</SettingsRow>
								</li>
							);
						})}
					</ul>
				) : null}

				{loadingProviders ? null : providersUnavailable ? (
					<SettingsRow icon={<IconLogin />} title='Sign-in providers' detail="Couldn't load your connected providers">
						<Button size='sm' variant='secondary' onPress={retryProviders} aria-label='Retry loading sign-in methods'>
							Try again
						</Button>
					</SettingsRow>
				) : (
					signInProviders.map((provider) => {
						const account = accounts.find((value) => value.providerId === provider);
						const label = oauthProviderNames[provider as OAuthProvider];

						return (
							<SettingsRow key={provider} icon={<IconLogin />} title={label} detail={account ? "Connected" : "Not connected"}>
								{account ? (
									<RowMenu
										label={"Actions for " + label}
										items={[
											{
												id: "disconnect",
												label: "Disconnect",
												danger: true,
												onAction: () => setDisconnecting({ id: account.id, label }),
											},
										]}
									/>
								) : (
									<Button size='sm' variant='secondary' aria-label={(providerNeedsLogin ? "Sign in again to connect " : "Connect ") + label} isPending={connecting === provider} isDisabled={connecting !== null || !providers.includes(provider)} onPress={() => void connectProvider(provider)}>
										{providerNeedsLogin ? "Sign in again" : "Connect"}
									</Button>
								)}
							</SettingsRow>
						);
					})
				)}
			</SettingsGroup>

			<SettingsGroup title='Developer' description='Keys that call the API as you.'>
				<SettingsRow icon={<IconKey />} title='Personal API keys' detail={activeKeyCount === null ? undefined : activeKeyCount === 0 ? "No active keys" : pluralize(activeKeyCount, "active key")}>
					<Link href='/account/api-keys' aria-label='Manage personal API keys' className='button button--secondary button--sm'>
						Manage
						<IconChevronRight size={16} aria-hidden='true' />
					</Link>
				</SettingsRow>
			</SettingsGroup>

			<SettingsGroup title='Sessions' description='Where you are signed in.'>
				<SettingsRow icon={<IconDevices />} title='Other devices' detail='You stay signed in here.'>
					<Button size='sm' variant='secondary' onPress={() => setSigningOut("others")}>
						Sign out of all other devices
					</Button>
				</SettingsRow>
				<SettingsRow icon={<IconLogout />} title='Every device' detail='Including this one.'>
					<Button size='sm' variant='danger-soft' onPress={() => setSigningOut("everywhere")}>
						Sign out everywhere
					</Button>
				</SettingsRow>
			</SettingsGroup>

			<Modal.Backdrop
				isOpen={addingPasskey}
				onOpenChange={(open) => {
					if (!open && !passkeyBusy) {
						setAddingPasskey(false);
						setPasskeyName("");
					}
				}}
			>
				<Modal.Container placement='auto'>
					<Modal.Dialog className='w-full sm:max-w-md'>
						<Modal.CloseTrigger />
						<Modal.Header>
							<Modal.Heading>Add passkey</Modal.Heading>
						</Modal.Header>
						<Form
							onSubmit={(event) => {
								event.preventDefault();
								void addPasskey();
							}}
						>
							<Modal.Body className='flex flex-col gap-4'>
								<TextField value={passkeyName} onChange={setPasskeyName} maxLength={100} autoFocus>
									<Label>Passkey name</Label>
									<PlainInput placeholder='For example: Work laptop' />
								</TextField>
							</Modal.Body>
							<DialogFooter submit busy={passkeyBusy} submitLabel='Add passkey' onCancel={() => setAddingPasskey(false)} />
						</Form>
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>

			<ConfirmDialog isOpen={removingPasskey !== null} onClose={() => setRemovingPasskey(null)} title={`Remove ${removingPasskey?.name || "Unnamed passkey"}?`} confirmLabel='Remove passkey' onConfirm={() => (removingPasskey ? removePasskey(removingPasskey) : undefined)}>
				You can no longer sign in with this passkey. Email codes keep working.
			</ConfirmDialog>

			<ConfirmDialog isOpen={disconnecting !== null} onClose={() => setDisconnecting(null)} title={`Disconnect ${disconnecting?.label ?? ""}?`} confirmLabel='Disconnect' onConfirm={() => (disconnecting ? disconnectProvider(disconnecting.id, disconnecting.label) : undefined)}>
				You can no longer sign in with {disconnecting?.label}. You can connect it again later.
			</ConfirmDialog>

			<AlertDialog
				isOpen={signingOut !== null}
				onOpenChange={(next) => {
					if (!next && !signOutBusy) setSigningOut(null);
				}}
			>
				<AlertDialog.Backdrop isKeyboardDismissDisabled={false}>
					<AlertDialog.Container>
						<AlertDialog.Dialog>
							<AlertDialog.Header>
								<AlertDialog.Icon status='danger' />
								<AlertDialog.Heading>{signingOut === "everywhere" ? "Sign out everywhere?" : "Sign out of all other devices?"}</AlertDialog.Heading>
							</AlertDialog.Header>
							<AlertDialog.Body>
								<p>{signingOut === "everywhere" ? "You will be signed out on this device and on every other device. You will need to sign in again." : "You stay signed in on this device. Everyone using another device will need to sign in again."}</p>
							</AlertDialog.Body>
							<AlertDialog.Footer>
								<Button variant='secondary' isDisabled={signOutBusy} onPress={() => setSigningOut(null)}>
									Cancel
								</Button>
								<Button variant='danger' isPending={signOutBusy} onPress={() => void confirmSignOut()}>
									{signingOut === "everywhere" ? "Sign out everywhere" : "Sign out other devices"}
								</Button>
							</AlertDialog.Footer>
						</AlertDialog.Dialog>
					</AlertDialog.Container>
				</AlertDialog.Backdrop>
			</AlertDialog>
		</Page>
	);
}
