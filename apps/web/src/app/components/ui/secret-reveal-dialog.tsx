"use client";

import type { ReactNode } from "react";
import { Alert, Button, Modal } from "@heroui/react";
import { CopyableValue } from "@components/ui/copyable-value";

type SecretRevealDialogProps = {
	isOpen: boolean;
	onClose: () => void;
	/** "Save your API key" */
	title: string;
	/** What the secret is: "API key", "Crane token". Used as written, so product names keep their capitals. */
	label: string;
	/** The label mid-sentence when it differs ("signing secret" for "Signing secret"). Defaults to `label`. */
	labelInSentence?: string;
	secret: string;
	/** Extra content under the value, for example a command that uses it. */
	children?: ReactNode;
};

/** Shows a secret once: the value with Copy. It only closes through "I saved this …", so it can't be dismissed by accident. */
export function SecretRevealDialog({ isOpen, onClose, title, label, labelInSentence, secret, children }: SecretRevealDialogProps) {
	const inSentence = labelInSentence ?? label;

	return (
		<Modal isOpen={isOpen}>
			<Modal.Backdrop isDismissable={false}>
				<Modal.Container placement='auto' size='md'>
					<Modal.Dialog className='w-full max-w-lg'>
						<Modal.Header>
							<Modal.Heading>{title}</Modal.Heading>
						</Modal.Header>
						<Modal.Body className='flex flex-col gap-4'>
							<Alert status='warning'>
								<Alert.Indicator />
								<Alert.Content>
									<Alert.Title>You won&apos;t see this {inSentence} again</Alert.Title>
									<Alert.Description>Copy it now and store it somewhere safe.</Alert.Description>
								</Alert.Content>
							</Alert>
							<div className='bg-surface-secondary flex min-w-0 items-center rounded-xl px-3 py-2'>
								<CopyableValue value={secret} label={label} tail={8} className='flex-1' />
							</div>
							{children}
						</Modal.Body>
						<Modal.Footer>
							<Button variant='primary' onPress={onClose}>
								I saved this {inSentence}
							</Button>
						</Modal.Footer>
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>
		</Modal>
	);
}
