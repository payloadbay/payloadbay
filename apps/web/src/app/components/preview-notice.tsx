"use client";

import { Alert } from "@heroui/react";

/** Full-width banner under the top bar on disposable PR previews. One line; truncates on phones with the full text in a tooltip. */
export function PreviewNotice() {
	const text = "PR preview: demo data resets on redeploy. Use test webhooks only, never real credentials.";

	return (
		<Alert status='warning' role='note' aria-label='Preview mode' className='min-h-0 w-full min-w-0 max-w-full items-center overflow-hidden rounded-none border-b px-4 py-1.5 text-xs'>
			<Alert.Indicator className='size-[18px] shrink-0 [&_svg]:size-[18px] [&_svg]:shrink-0' />
			<Alert.Content className='min-w-0 flex-1 overflow-hidden'>
				<Alert.Description className='block truncate' title={text}>
					{text}
				</Alert.Description>
			</Alert.Content>
		</Alert>
	);
}
