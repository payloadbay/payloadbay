"use client";

import { use, useState, type FormEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, Checkbox, CheckboxGroup, Description, FieldError, Form, Label, Modal, TextField } from "@heroui/react";
import { IconKey, IconPencil, IconPlus, IconTrash, IconUnlink } from "@tabler/icons-react";
import { ConfirmDialog } from "@components/ui/confirm-dialog";
import { CopyableValue } from "@components/ui/copyable-value";
import { DialogFooter } from "@components/ui/dialog-form";
import { Page } from "@components/ui/page-header";
import { ErrorState, ListSkeleton, NoAccessState, NotFoundState } from "@components/ui/page-state";
import { PlainInput } from "@components/ui/plain-input";
import { RelativeTime } from "@components/ui/relative-time";
import { ResourceTable } from "@components/ui/resource-table";
import { RowMenu } from "@components/ui/row-menu";
import { StatusChip } from "@components/ui/status-chip";
import type { Destination } from "@components/destinations-shared";
import { api, ApiFailure } from "@lib/api-client";
import { craneDisplayName, craneServesNote, type CraneCredential } from "@lib/crane";
import { notify } from "@lib/feedback";
import { pluralize } from "@lib/format";
import { useApiResource } from "@lib/use-api-resource";
import { CraneConnection, CraneModal, CraneStartSteps, CraneTokenDialog, useCraneConnection } from "@components/crane/crane-parts";

type Served = CraneCredential["targets"][number];

type Confirmation = {
	title: string;
	body: ReactNode;
	label: string;
	status?: "danger" | "warning";
	run: () => Promise<unknown>;
};

function failure(cause: unknown) {
	if (cause instanceof ApiFailure && cause.code === "crane_url_required") return "Every target on a Crane with several targets needs a local URL. Edit the target and add one.";

	return cause instanceof Error ? cause.message : "Try again.";
}

/** One running Crane: its connection, the targets it serves, and its token. Targets join or leave without a new token. */
export default function CranePage({ params }: { params: Promise<{ projectId: string; craneId: string }> }) {
	const { projectId, craneId } = use(params);

	const router = useRouter();

	const craneResource = useApiResource<CraneCredential>("/crane-credentials/" + craneId);
	const listResource = useApiResource<{ credentials: CraneCredential[] }>("/projects/" + projectId + "/crane-credentials");
	const destinationsResource = useApiResource<Destination[]>("/projects/" + projectId + "/target-groups");
	const live = useCraneConnection(craneResource.data ? craneId : null, craneResource.data);

	const [renaming, setRenaming] = useState(false);
	const [adding, setAdding] = useState(false);
	const [confirming, setConfirming] = useState<Confirmation | null>(null);
	const [rotated, setRotated] = useState<{ credential: CraneCredential; token: string } | null>(null);

	const destinationsHref = "/projects/" + projectId + "/targets";

	if (craneResource.isLoading)
		return (
			<Page title='Crane'>
				<ListSkeleton label='Loading the Crane…' rows={3} />
			</Page>
		);

	const error = craneResource.error;
	if (error instanceof ApiFailure && error.status === 404) return <NotFoundState title='Crane not found' description='Its token may have been revoked or replaced.' backHref={destinationsHref} backLabel='Back to Destinations' />;
	if (error instanceof ApiFailure && error.status === 403)
		return (
			<Page title='Crane'>
				<NoAccessState title="You can't view this Crane" description='Ask a project admin to give you access to destinations.' />
			</Page>
		);
	if (error || !craneResource.data) return <ErrorState size='page' title="Couldn't load the Crane" description={error?.message} onRetry={() => void craneResource.refresh()} />;

	const crane = live ?? craneResource.data;
	const name = craneDisplayName(crane);

	async function reload() {
		await Promise.all([craneResource.refresh(), listResource.refresh(), destinationsResource.refresh()]);
	}

	async function run(action: () => Promise<unknown>, failed: string) {
		try {
			await action();
			await reload();
		} catch (cause) {
			notify.failed(failed, { description: failure(cause) });
			throw cause;
		}
	}

	function removeTarget(target: Served) {
		setConfirming({
			title: `Remove ${target.name} from ${name}?`,
			body: "The Crane stops delivering its events at its next heartbeat. The target stays in its destination and can join a Crane again.",
			label: "Remove target",
			run: () => run(() => api("/crane-credentials/" + crane.id + "/targets/" + target.id, { method: "DELETE" }), "Couldn't remove " + target.name),
		});
	}

	function rotate() {
		setConfirming({
			title: `Replace the token of ${name}?`,
			body: crane.state === "connected" ? "The running Crane disconnects. Start it again with the new token, which is shown once." : "The current token stops working. Start the Crane with the new token, which is shown once.",
			label: "Replace token",
			status: "warning",
			run: async () => {
				try {
					const next = await api<CraneCredential & { token: string }>("/projects/" + projectId + "/crane-credentials", { method: "POST", json: { name, targetIds: crane.targets.map((target) => target.id), move: true } });
					setRotated({ credential: next, token: next.token });
				} catch (cause) {
					notify.failed("Couldn't replace the token", { description: failure(cause) });
					throw cause;
				}
			},
		});
	}

	function revoke() {
		setConfirming({
			title: `Revoke the token of ${name}?`,
			body: `The Crane disconnects, and ${crane.targets.length === 1 ? crane.targets[0]!.name : `its ${pluralize(crane.targets.length, "target")}`} stop receiving events until they join a Crane again. The targets stay in their destinations.`,
			label: "Revoke token",
			run: async () => {
				try {
					await api("/crane-credentials/" + crane.id, { method: "DELETE" });
				} catch (cause) {
					notify.failed("Couldn't revoke the token", { description: failure(cause) });
					throw cause;
				}

				notify.done(name + " revoked");
				router.push(destinationsHref);
			},
		});
	}

	const single = crane.targets.length === 1;

	return (
		<Page
			title={name}
			description={"Serves " + (single ? crane.targets[0]!.name : pluralize(crane.targets.length, "target")) + ", with one token."}
			meta={
				<span className='flex flex-wrap items-center gap-2 text-sm'>
					<StatusChip domain='crane' status={crane.state} dot />
					<span className='text-muted'>
						{crane.lastSeenAt ? (
							<>
								Last seen <RelativeTime value={crane.lastSeenAt} />
							</>
						) : (
							"Never connected"
						)}
					</span>
				</span>
			}
			actions={
				<>
					<Button variant='primary' onPress={() => setAdding(true)}>
						<IconPlus size={18} aria-hidden='true' />
						Add targets
					</Button>
					<RowMenu
						size='md'
						label={"Actions for " + name}
						items={[
							{
								id: "rename",
								label: "Rename",
								icon: <IconPencil />,
								onAction: () => setRenaming(true),
							},
							{
								id: "rotate",
								label: "Replace token…",
								description: "For a lost or leaked token",
								icon: <IconKey />,
								onAction: rotate,
							},
							{
								id: "revoke",
								label: "Revoke token…",
								icon: <IconTrash />,
								danger: true,
								onAction: revoke,
							},
						]}
					/>
				</>
			}
		>
			<section aria-labelledby='crane-targets' className='flex min-w-0 flex-col gap-2'>
				<h2 id='crane-targets' className='text-base font-semibold'>
					Targets
				</h2>
				<ResourceTable<Served>
					label={"Targets served by " + name}
					rows={crane.targets}
					getId={(target) => target.id}
					paginate={false}
					columns={[
						{ id: "name", label: "Target", render: (target) => <span className='truncate font-medium'>{target.name}</span> },
						{
							id: "destination",
							label: "Destination",
							width: 180,
							optional: true,
							render: (target) => <span className='text-muted truncate text-sm'>{target.groupName}</span>,
						},
						{ id: "url", label: "Local URL", render: (target) => (target.deliveryUrl ? <CopyableValue value={target.deliveryUrl} label='Local URL' tail={16} className='flex-1' /> : <span className='text-muted text-sm'>Set on its machine</span>) },
					]}
					renderMenu={(target) => (
						<RowMenu
							label={"Actions for " + target.name}
							items={[
								{
									id: "remove",
									label: "Remove from this Crane…",
									icon: <IconUnlink />,
									danger: true,
									isDisabled: single,
									description: single ? "A Crane needs one target. Revoke the token instead." : undefined,
									onAction: () => removeTarget(target),
								},
							]}
						/>
					)}
					mobile={(target) => ({ title: target.name, meta: <span className='text-muted text-xs'>{target.groupName}</span>, detail: target.deliveryUrl ?? "Set on its machine" })}
				/>
			</section>

			<Card className='flex min-w-0 flex-col gap-4 p-4 sm:p-5'>
				<h2 className='text-base font-semibold'>Start this Crane</h2>
				{crane.state !== "connected" && <CraneConnection credentialId={crane.id} initial={crane} />}
				<CraneStartSteps localUrls={crane.targets.map((target) => target.deliveryUrl).filter((url): url is string => Boolean(url))} fallbackTarget={single && !crane.targets[0]!.deliveryUrl ? "http://127.0.0.1:3000/webhooks" : undefined} />
				<p className='text-muted text-sm'>Use the token you saved when this Crane was created. Lost it? Replace the token from the ⋯ menu.</p>
			</Card>

			{renaming && (
				<RenameDialog
					crane={crane}
					onClose={() => setRenaming(false)}
					onSaved={() => {
						setRenaming(false);
						void reload();
					}}
				/>
			)}
			{adding && (
				<AddTargetsDialog
					crane={crane}
					others={(listResource.data?.credentials ?? []).filter((other) => other.id !== crane.id)}
					destinations={destinationsResource.data ?? []}
					onClose={() => setAdding(false)}
					onAdded={(count) => {
						setAdding(false);
						notify.done(`${pluralize(count, "target")} added to ${name}`, { description: craneServesNote(crane.state, count) });
						void reload();
					}}
				/>
			)}
			{rotated && <CraneTokenDialog title={"New token for " + craneDisplayName(rotated.credential)} credentialId={rotated.credential.id} token={rotated.token} localUrls={rotated.credential.targets.map((target) => target.deliveryUrl)} onClose={() => router.replace(destinationsHref + "/cranes/" + rotated.credential.id)} />}
			<ConfirmDialog isOpen={confirming !== null} onClose={() => setConfirming(null)} title={confirming?.title ?? ""} confirmLabel={confirming?.label ?? ""} status={confirming?.status} onConfirm={async () => void (await confirming?.run())}>
				{confirming?.body}
			</ConfirmDialog>
		</Page>
	);
}

function RenameDialog({ crane, onClose, onSaved }: { crane: CraneCredential; onClose: () => void; onSaved: () => void }) {
	const [name, setName] = useState(crane.name ?? "");
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);

	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (!name.trim()) {
			setError("Enter a name.");

			return;
		}

		setBusy(true);
		try {
			await api("/crane-credentials/" + crane.id, { method: "PATCH", json: { name: name.trim() } });
			onSaved();
		} catch (cause) {
			notify.failed("Couldn't rename the Crane", { description: failure(cause) });
		} finally {
			setBusy(false);
		}
	}

	return (
		<CraneModal title='Rename Crane' onClose={onClose} busy={busy}>
			<Modal.Body>
				<Form id='crane-rename' autoComplete='off' validationBehavior='aria' onSubmit={submit}>
					<TextField
						autoFocus
						value={name}
						isInvalid={Boolean(error)}
						maxLength={100}
						onChange={(next) => {
							setName(next);
							setError("");
						}}
					>
						<Label>Name</Label>
						<PlainInput placeholder='My laptop' />
						<FieldError>{error}</FieldError>
					</TextField>
				</Form>
			</Modal.Body>
			<DialogFooter form='crane-rename' busy={busy} submitLabel='Save name' onCancel={onClose} />
		</CraneModal>
	);
}

type AddTargetsDialogProps = {
	crane: CraneCredential;
	others: CraneCredential[];
	destinations: Destination[];
	onClose: () => void;
	onAdded: (count: number) => void;
};

/** Crane targets of the project that this Crane doesn't serve. One served by another Crane moves here. */
function AddTargetsDialog({ crane, others, destinations, onClose, onAdded }: AddTargetsDialogProps) {
	const [chosen, setChosen] = useState<string[]>([]);
	const [busy, setBusy] = useState(false);

	const served = new Set(crane.targets.map((target) => target.id));
	const owner = new Map(others.flatMap((other) => other.targets.map((target) => [target.id, other] as const)));
	const candidates = destinations.flatMap((destination) => destination.targets.filter((target) => target.kind === "crane" && !served.has(target.id)).map((target) => ({ target, destination })));
	const moving = chosen.map((id) => owner.get(id)).filter((other): other is CraneCredential => Boolean(other));

	async function add() {
		setBusy(true);
		try {
			await api("/crane-credentials/" + crane.id + "/targets", { method: "POST", json: { targetIds: chosen, move: true } });
			onAdded(chosen.length);
		} catch (cause) {
			notify.failed("Couldn't add the targets", { description: failure(cause) });
		} finally {
			setBusy(false);
		}
	}

	return (
		<CraneModal title={"Add targets to " + craneDisplayName(crane)} onClose={onClose} busy={busy}>
			<Modal.Body className='flex flex-col gap-4'>
				{candidates.length === 0 ? (
					<p className='text-muted text-sm'>Every Crane target of this project is on this Crane. Add a Crane target to a destination first.</p>
				) : (
					<CheckboxGroup value={chosen} onChange={setChosen} isDisabled={busy}>
						<Label>Crane targets</Label>
						{candidates.map(({ target, destination }) => {
							const current = owner.get(target.id);

							return (
								<Checkbox key={target.id} value={target.id} isDisabled={!target.deliveryUrl}>
									<Checkbox.Control>
										<Checkbox.Indicator />
									</Checkbox.Control>
									<Checkbox.Content>
										<Label>
											{target.name}
											<span className='text-muted font-normal'> · {destination.name}</span>
										</Label>
										<Description className='truncate'>{!target.deliveryUrl ? "Give it a local URL first." : current ? "Moves here from " + craneDisplayName(current) : target.deliveryUrl}</Description>
									</Checkbox.Content>
								</Checkbox>
							);
						})}
					</CheckboxGroup>
				)}
				{moving.length > 0 && <p className='text-muted text-sm'>{[...new Set(moving.map(craneDisplayName))].join(", ")} stops serving the moved targets. A Crane left with no target is revoked.</p>}
			</Modal.Body>
			<DialogFooter submitLabel={chosen.length ? `Add ${pluralize(chosen.length, "target")}` : "Add targets"} onSubmit={() => void add()} busy={busy} isDisabled={chosen.length === 0} onCancel={onClose} />
		</CraneModal>
	);
}
