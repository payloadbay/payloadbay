"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { FieldError, Form, Label, Modal, TextField } from "@heroui/react";
import { PlainInput } from "@components/ui/plain-input";
import { DialogFooter } from "@components/ui/dialog-form";
import { RowMenu, type RowMenuItem } from "@components/ui/row-menu";
import { ConfirmDialog } from "@components/ui/confirm-dialog";
import { useDashboard } from "@components/shell/dashboard-context";
import { api } from "@lib/api-client";
import { notify } from "@lib/feedback";
import type { Permission } from "@contracts/permissions";

type ScopeKind = "organization" | "workspace" | "project";

const paths: Record<ScopeKind, string> = {
	organization: "/organizations/",
	workspace: "/workspaces/",
	project: "/projects/",
};

const nouns: Record<ScopeKind, string> = {
	organization: "organization",
	workspace: "workspace",
	project: "project",
};

type ScopeActionsMenuProps = {
	type: ScopeKind;
	id: string;
	name: string;
	permissions: readonly Permission[];
	/** Where to go after archiving: the parent overview. */
	parentHref: string;
	/** What else disappears with it: "its 3 workspaces and 12 projects". */
	contents?: string;
	/** Called after a rename, for pages that load the scope themselves. */
	onRenamed?: () => void;
};

function message(cause: unknown) {
	return cause instanceof Error ? cause.message : "Try again.";
}

/**
 * The ⋯ menu in an organization, workspace or project header: Rename for admins and, last and in danger color,
 * Archive for owners, confirmed by typing the name for organizations and projects.
 */
export function ScopeActionsMenu({ type, id, name, permissions, parentHref, contents, onRenamed }: ScopeActionsMenuProps) {
	const { reload } = useDashboard();
	const router = useRouter();

	const [renaming, setRenaming] = useState(false);
	const [archiving, setArchiving] = useState(false);
	const [draft, setDraft] = useState(name);
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);

	const canRename = permissions.includes("members.manage");
	const canArchive = permissions.includes("ownership.transfer");

	const items: RowMenuItem[] = [
		...(canRename
			? [
					{
						id: "rename",
						label: "Rename",
						onAction: () => {
							setDraft(name);
							setError("");
							setRenaming(true);
						},
					},
				]
			: []),
		...(canArchive
			? [
					{
						id: "archive",
						label: `Archive ${nouns[type]}`,
						danger: true,
						onAction: () => setArchiving(true),
					},
				]
			: []),
	];

	if (!items.length) return null;

	async function rename(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const next = draft.trim();
		if (!next) {
			setError("Enter a name.");

			return;
		}

		if (next === name) {
			setRenaming(false);

			return;
		}

		setBusy(true);
		try {
			await api(paths[type] + id, { method: "PATCH", json: { name: next } });
			setRenaming(false);
			await reload();
			onRenamed?.();
		} catch (cause) {
			notify.failed(`Couldn't rename ${name}`, { description: message(cause) });
		} finally {
			setBusy(false);
		}
	}

	async function archive() {
		try {
			await api(paths[type] + id, { method: "DELETE" });
		} catch (cause) {
			notify.failed(`Couldn't archive ${name}`, { description: message(cause) });
			throw cause;
		}

		notify.done(`${name} archived`);
		await reload();
		router.push(parentHref);
	}

	return (
		<>
			<RowMenu label={`Actions for ${name}`} items={items} size='md' />

			<Modal
				isOpen={renaming}
				onOpenChange={(open) => {
					if (!open && !busy) setRenaming(false);
				}}
			>
				<Modal.Backdrop>
					<Modal.Container placement='auto'>
						<Modal.Dialog className='w-full max-w-md'>
							<Modal.CloseTrigger />
							<Modal.Header>
								<Modal.Heading className='truncate'>Rename {nouns[type]}</Modal.Heading>
							</Modal.Header>
							<Modal.Body>
								<Form id={`rename-${type}`} validationBehavior='aria' onSubmit={(event) => void rename(event)}>
									<TextField
										value={draft}
										onChange={(value) => {
											setDraft(value);
											setError("");
										}}
										isInvalid={Boolean(error)}
										autoFocus
										className='w-full'
									>
										<Label>Name</Label>
										<PlainInput maxLength={100} />
										<span className='min-h-5'>{error && <FieldError className='px-0'>{error}</FieldError>}</span>
									</TextField>
									<p className='text-muted text-xs'>The URL name stays the same, so links keep working.</p>
								</Form>
							</Modal.Body>
							<DialogFooter form={`rename-${type}`} busy={busy} submitLabel='Save name' onCancel={() => setRenaming(false)} />
						</Modal.Dialog>
					</Modal.Container>
				</Modal.Backdrop>
			</Modal>

			<ConfirmDialog isOpen={archiving} onClose={() => setArchiving(false)} title={`Archive ${name}?`} confirmLabel={`Archive ${nouns[type]}`} typeToConfirm={type === "workspace" ? undefined : name} onConfirm={archive}>
				{`${name}${contents ? ` and ${contents}` : ""} ${contents ? "disappear" : "disappears"} for everyone and stop accepting webhooks right away. Deliveries already queued still finish. Its data is kept, but restoring it needs an instance operator.`}
			</ConfirmDialog>
		</>
	);
}
