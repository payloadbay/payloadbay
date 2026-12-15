"use client";

import { Button, Chip } from "@heroui/react";
import { IconTestPipe } from "@tabler/icons-react";
import { testReceiverPath } from "@contracts/test-receiver";

/** The default name of a destination or target that uses the test receiver. */
export const testReceiverName = "Test receiver";

/** What the test receiver does, shown under the URL field once it is filled in. */
export const testReceiverHint = "Answers every event with 200 and keeps nothing. For testing only: change it to your app's URL before you go live.";

/** The address of this instance's built-in test receiver. */
export function testReceiverUrl() {
	return typeof window === "undefined" ? "" : window.location.origin + testReceiverPath;
}

export function isTestReceiverUrl(value: string | null | undefined) {
	return Boolean(value) && value!.trim() === testReceiverUrl();
}

/** The name that goes with a URL: the test receiver's name is filled in with its address and leaves with it, a typed name stays. */
export function nameForUrl(name: string, deliveryUrl: string) {
	if (isTestReceiverUrl(deliveryUrl)) return name.trim() ? name : testReceiverName;

	return name === testReceiverName ? "" : name;
}

/** Offers the test receiver next to a URL field, for people without an app to deliver to yet. */
export function TestReceiverOffer({ onUse }: { onUse: (url: string) => void }) {
	return (
		<p className='text-muted flex flex-wrap items-center gap-x-1 text-sm'>
			No app to receive events yet?
			<Button size='sm' variant='ghost' className='px-1' onPress={() => onUse(testReceiverUrl())}>
				<IconTestPipe size={16} aria-hidden='true' />
				Use a test receiver
			</Button>
		</p>
	);
}

/** Marks a target that delivers to the test receiver, whatever it is called, so nobody takes it for a real app. */
export function TestReceiverChip({ target }: { target: { kind: string; deliveryUrl: string | null } }) {
	if (target.kind !== "http" || !isTestReceiverUrl(target.deliveryUrl)) return null;

	return (
		<Chip size='sm' variant='soft' color='warning' className='shrink-0'>
			Test only
		</Chip>
	);
}
