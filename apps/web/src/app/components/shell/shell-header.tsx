"use client";

import Link from "next/link";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Avatar, Button, Dropdown, Header, Label } from "@heroui/react";
import { IconBell, IconBook, IconKey, IconLogout, IconMenu2, IconSettings } from "@tabler/icons-react";
import { PreviewNotice } from "@components/preview-notice";
import { NotificationInbox } from "@components/notification-inbox";
import { useFeedbackToast } from "@lib/feedback";
import type { MeProfile } from "@types";

function initialsOf(name: string) {
	return (
		name
			.trim()
			.split(/\s+/)
			.slice(0, 2)
			.map((part) => part[0])
			.join("")
			.toUpperCase() || "?"
	);
}

/** Preview notice, navigation toggle, brand, inbox and account menu. */
export function ShellHeader({ me, preview, onToggleNavigation }: { me: MeProfile; preview: boolean; onToggleNavigation: () => void }) {
	const router = useRouter();

	const [error, setError] = useState("");

	useFeedbackToast(error, "", { error: "Dashboard error" });

	async function signOut() {
		setError("");
		try {
			const result = await fetch("/api/auth/sign-out", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
			if (!result.ok) throw Error("Could not sign out. Please retry.");
			router.replace("/login");
			router.refresh();
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : "Could not sign out. Please retry.");
		}
	}

	return (
		<div className='bg-background w-full'>
			{preview && <PreviewNotice />}
			<div className='bg-background border-border flex min-h-16 flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b px-4 py-3 sm:px-6'>
				<div className='flex min-w-0 items-center gap-2'>
					<Button isIconOnly variant='ghost' aria-label='Toggle navigation' onPress={onToggleNavigation}>
						<IconMenu2 size={18} />
					</Button>
					<Link href='/' aria-label='Payload Bay home' className='shrink-0'>
						<Image src='/brand/payloadbay-logo-dark-transparent.svg' alt='Payload Bay' width={160} height={35} priority className='hidden min-[360px]:block' />
						<Image src='/brand/payloadbay-icon-dark-transparent.svg' alt='Payload Bay' width={32} height={32} priority className='min-[360px]:hidden' />
					</Link>
				</div>

				<div className='flex shrink-0 items-center gap-2'>
					{me.passkeyEnrollmentRequired && (
						<Link href='/account' className='button button--secondary button--sm'>
							Add required passkey
						</Link>
					)}
					<NotificationInbox />
					<Dropdown>
						<Dropdown.Trigger aria-label='Account menu' className='rounded-full outline-offset-4'>
							<Avatar size='sm'>
								<Avatar.Fallback>{initialsOf(me.user.name)}</Avatar.Fallback>
							</Avatar>
						</Dropdown.Trigger>
						<Dropdown.Popover placement='bottom end' className='w-64 max-w-[calc(100vw-2rem)]'>
							<Dropdown.Menu aria-label='Account actions'>
								<Dropdown.Section>
									<Header className='flex flex-col gap-1 px-2 py-2'>
										<span className='truncate font-medium'>{me.user.name}</span>
										<span className='text-muted truncate text-xs'>{me.user.email}</span>
									</Header>
									<Dropdown.Item id='notification-preferences' textValue='Notification settings' href='/account/notifications'>
										<IconBell size={18} aria-hidden='true' />
										<Label>Notification settings</Label>
									</Dropdown.Item>
									<Dropdown.Item id='account' textValue='Account settings' href='/account'>
										<IconSettings size={18} aria-hidden='true' />
										<Label>Account settings</Label>
									</Dropdown.Item>

									<Dropdown.Item id='api-keys' textValue='Personal API keys' href='/account/api-keys'>
										<IconKey size={18} aria-hidden='true' />
										<Label>Personal API keys</Label>
									</Dropdown.Item>
									<Dropdown.Item id='api-docs' textValue='API documentation' href='/docs/api'>
										<IconBook size={18} aria-hidden='true' />
										<Label>API documentation</Label>
									</Dropdown.Item>

									<Dropdown.Item className='text-danger' id='sign-out' textValue='Sign out' onAction={() => void signOut()}>
										<IconLogout size={18} aria-hidden='true' />
										<Label>Sign out</Label>
									</Dropdown.Item>
								</Dropdown.Section>
							</Dropdown.Menu>
						</Dropdown.Popover>
					</Dropdown>
				</div>
			</div>
		</div>
	);
}
