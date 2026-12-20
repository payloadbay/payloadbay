"use client";

import { useRouter } from "next/navigation";
import { Avatar, Dropdown, Header, Label, Separator } from "@heroui/react";
import { IconActivityHeartbeat, IconBook, IconDots, IconKeyboard, IconLogout } from "@tabler/icons-react";
import { useInstanceLinks } from "@lib/app-providers";
import { notify } from "@lib/feedback";
import { resetApiCache } from "@lib/use-api-resource";
import { cn } from "@lib/cn";
import type { MeProfile } from "@types";
import { accountLinks, scopeIcons } from "./navigation-model";
import { OPEN_SHORTCUTS_EVENT } from "./shortcut-help";

export function initialsOf(name: string) {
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

/** Signs out and returns to the sign-in page; a failure is a toast with Try again. */
/**
 * The one sign-out: ends the session, clears cached data and, unless `stay` is set, opens sign-in.
 * Resolves to whether it worked; a failure is reported with Try again.
 */
export function useSignOut({ stay = false }: { stay?: boolean } = {}) {
	const router = useRouter();

	return async function signOut(): Promise<boolean> {
		try {
			const result = await fetch("/api/auth/sign-out", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
			if (!result.ok) throw Error("Sign-out failed");
			resetApiCache();
			if (!stay) {
				router.replace("/login");
				router.refresh();
			}

			return true;
		} catch {
			notify.failed("Couldn't sign out", { retry: () => void signOut() });

			return false;
		}
	};
}

/**
 * The account row in the sidebar footer and its menu: account pages, instance administration for admins,
 * the API documentation, the service status page on the hosted service, and Sign out.
 */
export function AccountMenu({ me, instanceAccess, collapsed }: { me: MeProfile; instanceAccess: boolean; collapsed: boolean }) {
	const signOut = useSignOut();
	const { statusUrl } = useInstanceLinks();

	const InstanceIcon = scopeIcons.instance;

	return (
		<Dropdown>
			<Dropdown.Trigger aria-label='Account menu' className={cn("hover:bg-default flex w-full min-w-0 items-center gap-2.5 rounded-xl p-2 text-left outline-offset-2", collapsed && "justify-center p-1")}>
				<Avatar size='sm' className='shrink-0'>
					<Avatar.Fallback>{initialsOf(me.user.name)}</Avatar.Fallback>
				</Avatar>
				{!collapsed && (
					<>
						<span className='flex min-w-0 flex-1 flex-col'>
							<span className='truncate text-[13px] font-medium'>{me.user.name}</span>
							<span className='text-muted truncate text-[11px]'>{me.user.email}</span>
						</span>
						<IconDots size={16} aria-hidden='true' className='text-muted shrink-0' />
					</>
				)}
			</Dropdown.Trigger>
			<Dropdown.Popover placement='top start' className='w-72 max-w-[calc(100vw-2rem)]'>
				<Dropdown.Menu aria-label='Account actions'>
					<Dropdown.Section aria-label='Your account'>
						<Header className='flex items-center gap-2.5 px-2 py-2'>
							<Avatar size='sm' className='shrink-0'>
								<Avatar.Fallback>{initialsOf(me.user.name)}</Avatar.Fallback>
							</Avatar>
							<span className='flex min-w-0 flex-col'>
								<span className='truncate text-sm font-medium'>{me.user.name}</span>
								<span className='text-muted truncate text-xs'>{me.user.email}</span>
							</span>
						</Header>
						{accountLinks.map((item) => (
							<Dropdown.Item key={item.id} id={item.id} textValue={item.label} href={item.href}>
								<item.icon size={18} aria-hidden='true' />
								<Label>{item.label}</Label>
							</Dropdown.Item>
						))}
					</Dropdown.Section>
					<Separator />
					<Dropdown.Section aria-label='More'>
						{instanceAccess ? (
							<Dropdown.Item id='instance' textValue='All organizations' href='/organizations'>
								<InstanceIcon size={18} aria-hidden='true' />
								<Label>All organizations</Label>
							</Dropdown.Item>
						) : null}
						<Dropdown.Item id='api-docs' textValue='API documentation' href='/docs/api'>
							<IconBook size={18} aria-hidden='true' />
							<Label>API documentation</Label>
						</Dropdown.Item>
						{statusUrl ? (
							<Dropdown.Item id='status' textValue='Service status' href={statusUrl} target='_blank' rel='noreferrer'>
								<IconActivityHeartbeat size={18} aria-hidden='true' />
								<Label>Service status</Label>
							</Dropdown.Item>
						) : null}
						<Dropdown.Item id='shortcuts' textValue='Keyboard shortcuts' onAction={() => document.dispatchEvent(new CustomEvent(OPEN_SHORTCUTS_EVENT))}>
							<IconKeyboard size={18} aria-hidden='true' />
							<Label>Keyboard shortcuts</Label>
						</Dropdown.Item>
					</Dropdown.Section>
					<Separator />
					<Dropdown.Section aria-label='Session'>
						<Dropdown.Item id='sign-out' textValue='Sign out' onAction={() => void signOut()}>
							<IconLogout size={18} aria-hidden='true' />
							<Label>Sign out</Label>
						</Dropdown.Item>
					</Dropdown.Section>
				</Dropdown.Menu>
			</Dropdown.Popover>
		</Dropdown>
	);
}
