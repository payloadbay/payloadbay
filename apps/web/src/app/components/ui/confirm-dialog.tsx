"use client";

import { useState, type ReactNode } from "react";
import { AlertDialog, Button, Label, TextField } from "@heroui/react";
import { PlainInput } from "@components/ui/plain-input";

type ConfirmDialogProps = {
	isOpen: boolean;
	onClose: () => void;
	/** "Delete Example project?" */
	title: string;
	/** The exact consequence: "Deletes the route and its 1,301 events. This can't be undone." */
	children: ReactNode;
	/** "Delete route" */
	confirmLabel: string;
	/** Resolve to close; throw to keep it open (the caller shows a failure toast). */
	onConfirm: () => Promise<void> | void;
	/** Ask the user to type this name first. Only for deleting an organization or project. */
	typeToConfirm?: string;
	status?: "danger" | "warning" | "accent";
	/** Keeps the confirm button disabled, for an action that is blocked; the children say why and how to fix it. */
	isConfirmDisabled?: boolean;
};

/** Confirms a destructive or consequential action and names the object. */
export function ConfirmDialog({ isOpen, onClose, title, children, confirmLabel, onConfirm, typeToConfirm, status = "danger", isConfirmDisabled = false }: ConfirmDialogProps) {
	const [busy, setBusy] = useState(false);
	const [typed, setTyped] = useState("");

	const blocked = isConfirmDisabled || (typeToConfirm !== undefined && typed.trim() !== typeToConfirm);

	async function confirm() {
		setBusy(true);
		try {
			await onConfirm();
			setTyped("");
			onClose();
		} catch {
			// The caller reports the failure with a toast; the dialog stays open.
		} finally {
			setBusy(false);
		}
	}

	return (
		<AlertDialog
			isOpen={isOpen}
			onOpenChange={(next) => {
				if (!next && !busy) {
					setTyped("");
					onClose();
				}
			}}
		>
			<AlertDialog.Backdrop isKeyboardDismissDisabled={busy}>
				<AlertDialog.Container>
					<AlertDialog.Dialog className='max-w-md'>
						<AlertDialog.Header>
							<AlertDialog.Icon status={status} />
							<AlertDialog.Heading className='break-words'>{title}</AlertDialog.Heading>
						</AlertDialog.Header>
						<AlertDialog.Body className='flex flex-col gap-4'>
							<div className='text-muted text-sm'>{children}</div>
							{typeToConfirm !== undefined && (
								<TextField value={typed} onChange={setTyped} autoComplete='off'>
									<Label>
										Type <span className='text-foreground font-mono'>{typeToConfirm}</span> to confirm
									</Label>
									<PlainInput variant='secondary' />
								</TextField>
							)}
						</AlertDialog.Body>
						<AlertDialog.Footer>
							<Button variant='secondary' isDisabled={busy} slot='close'>
								Cancel
							</Button>
							<Button variant={status === "danger" ? "danger" : "primary"} isPending={busy} isDisabled={busy || blocked} onPress={() => void confirm()}>
								{confirmLabel}
							</Button>
						</AlertDialog.Footer>
					</AlertDialog.Dialog>
				</AlertDialog.Container>
			</AlertDialog.Backdrop>
		</AlertDialog>
	);
}
