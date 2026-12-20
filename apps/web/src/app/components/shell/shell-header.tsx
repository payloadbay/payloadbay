"use client";

import { Button, Kbd } from "@heroui/react";
import { IconFingerprint, IconLayoutSidebar, IconMenu2, IconSearch } from "@tabler/icons-react";
import { Link } from "react-aria-components";
import { PreviewNotice } from "@components/preview-notice";
import { NotificationInbox } from "@components/notification-inbox";
import type { MeProfile } from "@types";
import { ScopeBar, type ScopeBarProps } from "./shell-breadcrumbs";
import { ShellActionsTarget } from "./shell-actions";
import { useIsMac } from "@components/ui/use-shortcuts";

export type ShellHeaderProps = ScopeBarProps & {
	me: MeProfile;
	preview: boolean;
	/** The sidebar (desktop) or drawer (phone) is open. */
	navigationExpanded?: boolean;
	onToggleNavigation: () => void;
	onSearch: () => void;
};

/**
 * The top bar: navigation toggle, scope bar, the page's own actions when it has any (the flow editor's status,
 * Versions and Publish), search launcher (Ctrl K) and the notification bell.
 */
export function ShellHeader({ me, preview, navigationExpanded, onToggleNavigation, onSearch, ...scopeBar }: ShellHeaderProps) {
	const mac = useIsMac();

	return (
		<div className='bg-background w-full'>
			{preview && <PreviewNotice />}
			<div className='border-separator flex h-14 min-w-0 items-center gap-1 border-b px-2 md:h-13 md:gap-2 md:pr-4 md:pl-3'>
				<Button isIconOnly variant='ghost' size='sm' aria-label='Toggle navigation' aria-expanded={navigationExpanded} className='text-muted shrink-0' onPress={onToggleNavigation}>
					<IconMenu2 size={20} aria-hidden='true' className='md:hidden' />
					<IconLayoutSidebar size={18} aria-hidden='true' className='max-md:hidden' />
				</Button>

				<ScopeBar {...scopeBar} />

				<ShellActionsTarget className='flex min-w-0 shrink-0 items-center gap-1 empty:hidden md:gap-1.5' />

				<div className='ml-auto flex shrink-0 items-center gap-1 md:gap-1.5'>
					{me.passkeyEnrollmentRequired && (
						<Link href='/account' aria-label='Add required passkey' className='button button--secondary button--sm'>
							<IconFingerprint size={16} aria-hidden='true' />
							<span className='max-sm:hidden'>Add required passkey</span>
						</Link>
					)}
					<Button variant='ghost' aria-label='Search or jump to' aria-haspopup='dialog' className='bg-field text-muted hidden h-8 w-auto justify-start gap-2 rounded-xl px-2.5 text-[13px] font-normal shadow-[inset_0_0_0_1px_var(--field-border)] md:flex xl:w-[260px]' onPress={onSearch}>
						<IconSearch size={16} aria-hidden='true' className='shrink-0' />
						<span className='min-w-0 flex-1 truncate text-left max-xl:hidden'>Search or jump to…</span>
						<Kbd className='shrink-0'>
							<Kbd.Abbr keyValue={mac ? "command" : "ctrl"} />
							<Kbd.Content>K</Kbd.Content>
						</Kbd>
					</Button>
					<Button isIconOnly variant='ghost' size='sm' aria-label='Search or jump to' aria-haspopup='dialog' className='text-muted md:hidden' onPress={onSearch}>
						<IconSearch size={20} aria-hidden='true' />
					</Button>
					<NotificationInbox />
				</div>
			</div>
		</div>
	);
}
