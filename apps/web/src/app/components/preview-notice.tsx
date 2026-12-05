"use client";

import { Alert } from "@heroui/react";

export function PreviewNotice() {
	return (
		<Alert status='warning' role='note' aria-label='Preview mode' className='rounded-none border-b text-xs'>
			<Alert.Indicator />
			<Alert.Content>
				<Alert.Description>
					<strong>Disposable PR preview.</strong> Shared demo data resets on redeployment. Do not use production credentials or sensitive data. Use provider test webhooks only.
				</Alert.Description>
			</Alert.Content>
		</Alert>
	);
}
