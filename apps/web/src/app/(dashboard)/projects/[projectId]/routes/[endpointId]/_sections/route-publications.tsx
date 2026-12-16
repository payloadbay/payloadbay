"use client";

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Button, Card, Checkbox, Chip, Label, ListBox, ScrollShadow, Select, Switch, TextField } from "@heroui/react";
import { IconArrowBackUp, IconCircleCheck, IconCircleDashed, IconRocket, IconSitemap, IconTestPipe } from "@tabler/icons-react";
import Link from "next/link";
import { ConfirmDialog } from "@components/ui/confirm-dialog";
import { PlainInput } from "@components/ui/plain-input";
import { EmptyState, ListSkeleton } from "@components/ui/page-state";
import { Page } from "@components/ui/page-header";
import { RelativeTime } from "@components/ui/relative-time";
import { RowMenu } from "@components/ui/row-menu";
import { StatusChip } from "@components/ui/status-chip";
import { api } from "@lib/api-client";
import { cn } from "@lib/cn";
import { notify } from "@lib/feedback";
import { formatNumber, pluralize } from "@lib/format";
import { diffLines, foldUnchanged, type DiffRow } from "./line-diff";
import { RestrictedSection } from "./restricted-section";
import { attributeDiagnostics, diagnosticPlace } from "@components/flow/flow-model";
import { missingSecrets, publishedDrafts, stageNames, stages, type DraftReset, type Publication, type PublishedSource, type Route, type RouteWorkspace, type Stage } from "./route-types";

type Side = { label: string; bodies: Record<Stage, string>; secrets: Record<Stage, Record<string, string>> };

const files: Record<Stage, string> = { ingress: "ingress.ts", processing: "processing.ts" };

/** Errors that mean this installation can't run scripts at all; retrying can't help. */
export const scriptsOffCodes = ["executor_disabled", "executor_isolation_required"];

export const scriptsOffMessage = "Scripts can't run on this installation.";

export const scriptsOffDocs = "https://github.com/payloadbay/payloadbay/blob/master/docs/deployment/executor.md";

function sideOf(source: PublishedSource, label: string): Side {
	return {
		label,
		bodies: { ingress: source.ingress_body, processing: source.processing_body },
		secrets: { ingress: source.shared_versions.ingress?.secrets ?? {}, processing: source.shared_versions.processing?.secrets ?? {} },
	};
}

/** Secret changes by name only; values are never shown. */
function secretChanges(before: Side, after: Side) {
	const changes: { name: string; change: "added" | "removed" | "changed" }[] = [];
	const names = new Set(stages.flatMap((stage) => [...Object.keys(before.secrets[stage]), ...Object.keys(after.secrets[stage])]));

	for (const name of [...names].sort()) {
		const had = stages.some((stage) => name in before.secrets[stage]);
		const has = stages.some((stage) => name in after.secrets[stage]);

		if (had && !has) changes.push({ name, change: "removed" });
		else if (!had && has) changes.push({ name, change: "added" });
		else if (stages.some((stage) => before.secrets[stage][name] !== after.secrets[stage][name])) changes.push({ name, change: "changed" });
	}

	return changes;
}

/** "SIGNING v3, TOKEN v2" */
function secretList(secrets: { name: string; version: number }[]) {
	return [...new Set(secrets.map((secret) => `${secret.name} v${secret.version}`))].join(", ");
}

type RoutePublicationsProps = { workspace: RouteWorkspace };

const narrowQuery = "(max-width: 1023px)";

function subscribeNarrow(onChange: () => void) {
	const query = window.matchMedia(narrowQuery);
	query.addEventListener("change", onChange);

	return () => query.removeEventListener("change", onChange);
}

export function RoutePublications({ workspace }: RoutePublicationsProps) {
	const { route, history, savedSource, drafts, current, changes, endpointId, can, busy, scriptsEnabled, publishError } = workspace;

	// Publishing saves the flow and the secrets first, so unsaved edits of either are part of the draft here.
	const dirty = workspace.dirty || Boolean(workspace.flow?.dirty);

	const hasDraft = !route.activePublicationId || dirty || (changes?.count ?? 0) > 0;
	const currentVersion = history.find((publication) => publication.id === route.activePublicationId) ?? null;
	const nextVersion = Math.max(0, ...history.map((publication) => publication.version_number)) + 1;
	const publishable = can("code.publish");

	const newestFirst = useMemo(() => [...history].sort((left, right) => right.version_number - left.version_number), [history]);

	// Every route starts published, so the draft appears only once its edits exist; until the user picks a version, follow it.
	const [picked, setSelected] = useState<string | null>(null);
	const [comparePick, setComparePick] = useState<{ selected: string; id: string } | null>(null);
	const [sources, setSources] = useState<Record<string, PublishedSource>>({});
	const [loadFailed, setLoadFailed] = useState(false);
	const [activating, setActivating] = useState<Publication | null>(null);
	const [resetDraft, setResetDraft] = useState(true);
	const [confirmingPublish, setConfirmingPublish] = useState(false);
	const [note, setNote] = useState("");

	const pickedExists = picked === "draft" ? hasDraft : history.some((publication) => publication.id === picked);
	const selected = picked && pickedExists ? picked : hasDraft ? "draft" : (route.activePublicationId ?? "");

	/** The version before this one by number, skipping archived ones when there is another choice. */
	const previousOf = (id: string) => {
		const version = history.find((publication) => publication.id === id);
		if (!version) return null;
		const older = newestFirst.filter((publication) => publication.version_number < version.version_number);

		return older.find((publication) => !publication.archived) ?? older[0] ?? null;
	};

	// Compare with the current version, or with the one before it when the current version itself is selected; never with itself.
	const defaultCompare = selected === route.activePublicationId ? (previousOf(selected)?.id ?? "") : (route.activePublicationId ?? "");
	const compareWith = comparePick && comparePick.selected === selected && comparePick.id !== selected ? comparePick.id : defaultCompare;

	const rollbackTarget = currentVersion ? previousOf(currentVersion.id) : null;

	const description = "Each publish freezes the scripts and secrets as a numbered version. New events use the current version; events already received keep theirs.";

	const known = useMemo(() => ({ ...sources, ...(current ? { [current.id]: current } : {}) }), [sources, current]);

	useEffect(() => {
		const missing = [selected, compareWith, activating?.id].filter((id): id is string => Boolean(id) && id !== "draft" && !known[id as string]);
		if (!missing.length) return;
		let active = true;

		Promise.all(missing.map((id) => api<PublishedSource>("/endpoints/" + endpointId + "/publications?id=" + id))).then(
			(loaded) => {
				if (!active) return;
				setSources((previous) => ({ ...previous, ...Object.fromEntries(loaded.map((source) => [source.id, source])) }));
				setLoadFailed(false);
			},
			() => {
				if (active) setLoadFailed(true);
			},
		);

		return () => {
			active = false;
		};
	}, [selected, compareWith, activating, known, endpointId]);

	if (!savedSource || !drafts)
		return (
			<Page title='Versions' description={description}>
				<RestrictedSection title="You can't see this route's versions" permission='Read code' scopeName={workspace.projectName} />
			</Page>
		);

	const draftSide: Side = {
		label: "Draft",
		bodies: { ingress: savedSource.ingress.body, processing: savedSource.processing.body },
		secrets: { ingress: savedSource.ingress.secret_bindings, processing: savedSource.processing.secret_bindings },
	};

	const versionLabel = (id: string) => {
		const version = history.find((publication) => publication.id === id);

		return version ? `v${version.version_number}` : "Version";
	};

	const changedParts = [...(changes?.stages ?? []).map((stage) => `${stageNames[stage]} script`), ...(changes?.secrets.length ? [pluralize(changes.secrets.length, "secret")] : [])];

	const sideFor = (id: string): Side | null => (id === "draft" ? draftSide : known[id] ? sideOf(known[id], versionLabel(id)) : null);

	/** "Roll back to v2" for an older version, "Make v4 current" for a newer one. */
	const activationLabel = (publication: Publication) => (currentVersion && publication.version_number < currentVersion.version_number ? `Roll back to v${publication.version_number}` : `Make v${publication.version_number} current`);

	// A script that reads a secret the draft doesn't set would reject every request once published.
	const unset = missingSecrets(drafts);
	const publishBlocked = !scriptsEnabled ? scriptsOffMessage : unset.length ? `Add ${unset[0].name} first: the flow reads it ${unset[0].stage === "ingress" ? "while the sender waits" : "after acknowledging"}.` : null;

	async function activate(publication: Publication, reset: boolean) {
		const previousId = route.activePublicationId;
		try {
			const result = await api<{ id: string; version: number; secrets?: { name: string; version: number }[] }>("/endpoints/" + endpointId + "/publications", { method: "PATCH", json: { publicationId: publication.id, expectedVersion: route.version } });
			workspace.setRoute((previous) => ({ ...previous, version: result.version, activePublicationId: result.id }));
			setComparePick(null);
			setSelected(result.id);
			// With a secret rotated since then, a new version with the old scripts went live instead.
			const created = result.id !== publication.id;
			let replaced: DraftReset | null = null;
			if (reset) {
				const source = known[result.id] ?? (await api<PublishedSource>("/endpoints/" + endpointId + "/publications?id=" + result.id));
				replaced = await workspace.writeDrafts(publishedDrafts(source));
			} else await workspace.reload();
			notify.done(created ? `The scripts of v${publication.version_number} are current` : `v${publication.version_number} is current`, {
				description: [created ? `In a new version with ${secretList(result.secrets ?? [])}.` : "", replaced ? (created ? "The draft now matches it." : `The draft now matches v${publication.version_number}.`) : ""].filter(Boolean).join(" ") || undefined,
				undo: previousId ? () => void undoActivation(previousId, replaced) : undefined,
			});
		} catch (cause) {
			notify.failed(`Couldn't make v${publication.version_number} current`, { description: cause instanceof Error ? cause.message : undefined });
			throw cause;
		}
	}

	/** Undo a rollback: the previous version goes live again, and the draft gets back what it held. */
	async function undoActivation(previousId: string, replaced: DraftReset | null) {
		try {
			const latest = await api<Route>("/endpoints/" + endpointId);
			await api("/endpoints/" + endpointId + "/publications", { method: "PATCH", json: { publicationId: previousId, expectedVersion: latest.version } });
			setComparePick(null);
			setSelected(null);
			if (replaced) await workspace.writeDrafts(replaced);
			else await workspace.reload();
			notify.done("Rollback undone");
		} catch (cause) {
			notify.failed("Couldn't undo the rollback", { description: cause instanceof Error ? cause.message : undefined, retry: () => void undoActivation(previousId, replaced) });
		}
	}

	async function setArchived(publication: Publication, archived: boolean) {
		try {
			await api("/endpoints/" + endpointId + "/publications", { method: "PATCH", json: { publicationId: publication.id, expectedVersion: route.version, archived } });
			await workspace.reload();
			if (archived) notify.done(`v${publication.version_number} archived`, { undo: () => void setArchived(publication, false) });
			else notify.done(`v${publication.version_number} restored`);
		} catch (cause) {
			notify.failed(`Couldn't ${archived ? "archive" : "restore"} v${publication.version_number}`, { description: cause instanceof Error ? cause.message : undefined });
		}
	}

	function openActivation(publication: Publication) {
		setResetDraft(true);
		setActivating(publication);
	}

	const publishFailure = publishError && (
		<div role='alert' className='flex min-w-0 flex-1 flex-col gap-1 text-sm'>
			<span className='text-danger'>{scriptsOffCodes.includes(publishError.code) ? scriptsOffMessage : `Couldn't publish: ${publishError.message}`}</span>
			{publishError.diagnostics.length > 0 && (
				<ul className='text-muted flex min-w-0 flex-col gap-0.5 text-xs'>
					{attributeDiagnostics(workspace.flow?.state.compiled ?? null, publishError.diagnostics)
						.slice(0, 3)
						.map((item, index) => (
							<li key={index} className='min-w-0 truncate' title={item.diagnostic.message}>
								{workspace.flow ? diagnosticPlace(workspace.flow.definition, item) : `${stageNames[item.lane]} code, line ${item.line}`}: {item.diagnostic.message}
							</li>
						))}
				</ul>
			)}
			{publishError.diagnostics.length > 0 && (
				<Link
					href={(() => {
						const [first] = attributeDiagnostics(workspace.flow?.state.compiled ?? null, publishError.diagnostics);

						return first?.nodeId ? `?section=flow&step=${encodeURIComponent(first.nodeId)}` : "?section=flow";
					})()}
					className='link self-start text-xs'
				>
					Show in Flow
				</Link>
			)}
		</div>
	);

	const blockedLine = publishBlocked && (
		<span className='text-muted min-w-0 flex-1 text-xs'>
			{publishBlocked}{" "}
			{unset.length > 0 && scriptsEnabled && (
				<Link href={`?section=secrets&new=${encodeURIComponent(unset[0].name)}`} className='link'>
					Add secret
				</Link>
			)}
		</span>
	);

	const publishButton = (label: string) => (
		<Button isPending={busy} isDisabled={busy || Boolean(publishBlocked)} onPress={() => setConfirmingPublish(true)}>
			<IconRocket size={18} aria-hidden='true' />
			{label}
		</Button>
	);

	const publishDialog = (
		<ConfirmDialog
			isOpen={confirmingPublish}
			onClose={() => setConfirmingPublish(false)}
			status='accent'
			title={`Publish v${nextVersion}?`}
			confirmLabel={`Publish v${nextVersion}`}
			onConfirm={async () => {
				// A failure stays next to the Publish button; the dialog closes either way.
				if (await workspace.publish(note)) setNote("");
			}}
		>
			<div className='flex flex-col gap-2'>
				<p>{route.activePublicationId ? `New events use v${nextVersion}. Events already received keep the version they arrived with.` : "The route starts accepting requests with v1."}</p>
				{changedParts.length > 0 && route.activePublicationId && <p>Changes: {changedParts.join(", ")}.</p>}
				{dirty && <p>Unsaved edits are saved first and included.</p>}
				<TextField value={note} onChange={setNote} maxLength={500} className='text-foreground pt-1'>
					<Label>Note (optional)</Label>
					<PlainInput placeholder='What changed, for the version list' />
				</TextField>
			</div>
		</ConfirmDialog>
	);

	if (history.length === 0)
		return (
			<Page title='Versions' description={description}>
				<EmptyState
					title='Nothing published yet'
					icon={<IconRocket aria-hidden='true' />}
					action={
						<div className='flex flex-col items-center gap-2'>
							<div className='flex flex-wrap justify-center gap-2'>
								{can("code.test") && (
									<Link href='?section=test' className='button button--secondary'>
										<IconTestPipe size={18} aria-hidden='true' />
										Run Script test
									</Link>
								)}
								{publishable && publishButton("Publish v1")}
							</div>
							{blockedLine}
							{publishFailure}
						</div>
					}
				>
					<ul aria-label='Ready to publish' className='flex flex-col gap-2'>
						{stages.map((stage) => (
							<li key={stage} className='border-border flex min-w-0 items-center gap-3 rounded-xl border px-3 py-2'>
								<IconCircleCheck size={18} aria-hidden='true' className='text-success shrink-0' />
								<span className='min-w-0 flex-1 truncate text-sm font-medium'>{stageNames[stage]} script</span>
								<span className='text-muted shrink-0 text-xs'>{dirty ? "Unsaved edits" : "Draft saved"}</span>
							</li>
						))}
						<li className='border-border flex min-w-0 items-center gap-3 rounded-xl border px-3 py-2'>
							<IconCircleDashed size={18} aria-hidden='true' className='text-muted shrink-0' />
							<span className='min-w-0 flex-1 truncate text-sm font-medium'>Script test</span>
							<span className='text-muted shrink-0 text-xs'>Optional</span>
						</li>
					</ul>
				</EmptyState>
				{publishDialog}
			</Page>
		);

	const before = compareWith ? sideFor(compareWith) : null;
	const after = sideFor(selected);
	const selectedPublication = history.find((publication) => publication.id === selected) ?? null;
	const comparable = history.filter((publication) => publication.id !== selected);
	const onlyVersion = history.length === 1 && !hasDraft;

	return (
		<Page
			title='Versions'
			description={description}
			actions={
				publishable &&
				rollbackTarget &&
				!rollbackTarget.archived && (
					<Button variant='secondary' onPress={() => openActivation(rollbackTarget)}>
						<IconArrowBackUp size={18} aria-hidden='true' />
						Roll back to v{rollbackTarget.version_number}…
					</Button>
				)
			}
		>
			<div className='grid min-w-0 items-stretch gap-4 lg:grid-cols-[380px_minmax(0,1fr)]'>
				<Card className='min-w-0'>
					<Card.Header className='flex flex-row items-baseline justify-between gap-3'>
						<Card.Title>Versions</Card.Title>
						<span className='text-muted text-xs'>{formatNumber(history.length)} published</span>
					</Card.Header>
					<Card.Content>
						<ul aria-label='Versions' className='flex min-w-0 flex-col gap-1'>
							{hasDraft && (
								<li className='flex min-w-0 items-center gap-1'>
									<button type='button' aria-pressed={selected === "draft"} onClick={() => setSelected("draft")} className={cn("flex min-w-0 flex-1 flex-col gap-1 rounded-xl border border-dashed px-3 py-2 text-left transition-colors", selected === "draft" ? "border-accent bg-accent-soft" : "border-border hover:bg-surface-secondary")}>
										<span className='flex min-w-0 items-center gap-2'>
											<span className='min-w-0 flex-1 truncate text-sm font-medium'>Draft</span>
											<Chip size='sm' variant='soft' color='warning'>
												{route.activePublicationId ? pluralize(changes?.count ?? 0, "change") : "Not published"}
											</Chip>
										</span>
										<span className='text-muted truncate text-xs'>{dirty ? "Unsaved edits in Flow or Secrets" : changedParts.length ? `Not published · ${changedParts.join(", ")}` : "Not published"}</span>
									</button>
								</li>
							)}
							{history.map((publication) => {
								const isCurrent = publication.id === route.activePublicationId;
								const isLatest = publication.id === history[0]?.id;

								return (
									<li key={publication.id} className='flex min-w-0 items-center gap-1'>
										<button type='button' aria-pressed={selected === publication.id} onClick={() => setSelected(publication.id)} className={cn("flex min-w-0 flex-1 flex-col gap-1 rounded-xl border px-3 py-2 text-left transition-colors", selected === publication.id ? "border-accent bg-accent-soft" : "hover:bg-surface-secondary border-transparent")}>
											<span className='flex min-w-0 items-center gap-2'>
												<span className='min-w-0 flex-1 truncate font-mono text-sm font-medium'>v{publication.version_number}</span>
												{isCurrent && <StatusChip domain='publication' status='current' dot />}
												{publication.archived && <StatusChip domain='publication' status='archived' />}
											</span>
											<span className='text-muted flex min-w-0 items-center gap-1 truncate text-xs'>
												<span className='min-w-0 truncate' title={publication.created_by_name ? `Published by ${publication.created_by_name}` : undefined}>
													Published <RelativeTime value={publication.created_at} />
													{publication.created_by_name && ` by ${publication.created_by_name}`}
												</span>
											</span>
											{publication.note && (
												<span className='line-clamp-2 text-xs break-words' title={publication.note}>
													{publication.note}
												</span>
											)}
										</button>
										<RowMenu
											label={`Actions for v${publication.version_number}`}
											items={[
												{
													id: "current",
													label: `${activationLabel(publication)}…`,
													isDisabled: !publishable || isCurrent || publication.archived,
													description: isCurrent ? "Already current" : publication.archived ? "Restore it first" : undefined,
													onAction: () => openActivation(publication),
												},
												{
													id: "compare",
													label: "Compare with current",
													isDisabled: isCurrent,
													onAction: () => {
														setSelected(publication.id);
														setComparePick(null);
													},
												},
												{
													id: "archive",
													label: publication.archived ? "Restore" : "Archive",
													isDisabled: !publishable || (!publication.archived && (isCurrent || isLatest)),
													description: !publication.archived && (isCurrent || isLatest) ? "The current and latest versions stay available" : undefined,
													onAction: () => void setArchived(publication, !publication.archived),
												},
												{
													id: "delete",
													label: "Delete",
													danger: true,
													isDisabled: true,
													description: "Versions are kept so events can be replayed",
												},
											]}
										/>
									</li>
								);
							})}
						</ul>
					</Card.Content>
				</Card>

				<Card className='min-w-0'>
					{onlyVersion ? (
						<EmptyState
							bare
							title={`v${history[0].version_number} is current and the only version`}
							description='Change the flow or the secrets to start a draft. It shows up here to compare and publish.'
							icon={<IconRocket aria-hidden='true' />}
							action={
								<Link href='?section=flow' className='button button--secondary'>
									<IconSitemap size={18} aria-hidden='true' />
									Open Flow
								</Link>
							}
						/>
					) : (
						<>
							<Card.Header className='flex flex-row flex-wrap items-end justify-between gap-3'>
								<div className='min-w-0'>
									<Card.Title>{compareWith ? `${after?.label ?? (selected === "draft" ? "Draft" : versionLabel(selected))} compared with ${versionLabel(compareWith)}${compareWith === route.activePublicationId ? " (current)" : ""}` : `${versionLabel(selected)} is the first version`}</Card.Title>
									{selectedPublication ? (
										<Card.Description>
											Published <RelativeTime value={selectedPublication.created_at} />
											{selectedPublication.created_by_name && ` by ${selectedPublication.created_by_name}`}
											{selectedPublication.note && <span className='text-foreground block break-words'>{selectedPublication.note}</span>}
										</Card.Description>
									) : (
										selected === "draft" && route.activePublicationId && <Card.Description>{dirty ? "Includes unsaved edits" : pluralize(changes?.count ?? 0, "change")}</Card.Description>
									)}
								</div>
								{comparable.length > 0 && compareWith && (
									<Select variant='secondary' className='w-44' aria-label='Compare with' value={compareWith} onChange={(key) => setComparePick({ selected, id: String(key ?? "") })}>
										<Label>Compare with</Label>
										<Select.Trigger>
											<Select.Value />
											<Select.Indicator />
										</Select.Trigger>
										<Select.Popover>
											<ListBox>
												{comparable.map((publication) => (
													<ListBox.Item key={publication.id} id={publication.id} textValue={`v${publication.version_number}`}>
														v{publication.version_number}
														{publication.id === route.activePublicationId ? " (current)" : ""}
														<ListBox.ItemIndicator />
													</ListBox.Item>
												))}
											</ListBox>
										</Select.Popover>
									</Select>
								)}
							</Card.Header>
							<Card.Content className='flex min-w-0 flex-1 flex-col gap-4'>{loadFailed ? <p className='text-muted text-sm'>Couldn&apos;t load this version&apos;s scripts. Choose it again to retry.</p> : !compareWith ? <p className='text-muted text-sm'>Nothing was published before it, so there is nothing to compare.</p> : !before || !after ? <ListSkeleton label='Loading the comparison…' rows={3} /> : <Comparison before={before} after={after} />}</Card.Content>
						</>
					)}
					{selected === "draft" && publishable && (
						<Card.Footer className='border-border flex flex-wrap items-start justify-end gap-3 border-t pt-4'>
							{publishFailure ?? blockedLine ?? (dirty && <span className='text-muted mr-auto text-xs'>Unsaved edits are saved and included when you publish.</span>)}
							{publishButton(`Publish as v${nextVersion}…`)}
						</Card.Footer>
					)}
					{selectedPublication && selectedPublication.id !== route.activePublicationId && !selectedPublication.archived && publishable && (
						<Card.Footer className='border-border flex flex-wrap items-center justify-end gap-3 border-t pt-4'>
							<span className='text-muted mr-auto text-xs'>{currentVersion ? `v${currentVersion.version_number} is current` : "No version is current"}</span>
							<Button variant='secondary' onPress={() => openActivation(selectedPublication)}>
								{activationLabel(selectedPublication)}
							</Button>
						</Card.Footer>
					)}
				</Card>
			</div>

			{activating && (
				<ConfirmDialog isOpen onClose={() => setActivating(null)} status='accent' title={`${activationLabel(activating)}?`} confirmLabel={activationLabel(activating)} onConfirm={() => activate(activating, resetDraft)}>
					<div className='flex flex-col gap-3'>
						{known[activating.id]?.replaced_secrets?.length ? (
							<p>
								New events use the scripts of v{activating.version_number}. Events already received keep the version they arrived with. A secret was rotated since then, so this creates a new version with {secretList(known[activating.id].replaced_secrets ?? [])}; the old value doesn&apos;t come back.
							</p>
						) : (
							<p>New events use v{activating.version_number}. Events already received keep the version they arrived with. No new version is created.</p>
						)}
						<Checkbox variant='secondary' isSelected={resetDraft} onChange={setResetDraft}>
							<Checkbox.Control>
								<Checkbox.Indicator />
							</Checkbox.Control>
							<Checkbox.Content>
								<Label>Also reset the draft to v{activating.version_number}</Label>
							</Checkbox.Content>
						</Checkbox>
						<p className='text-xs'>{resetDraft ? `Your next publish starts from v${activating.version_number}${dirty ? "; unsaved edits are discarded" : ""}. Undo brings the draft back.` : "The draft keeps its code, so the next publish ships it again."}</p>
					</div>
				</ConfirmDialog>
			)}

			{publishDialog}
		</Page>
	);
}

function Comparison({ before, after }: { before: Side; after: Side }) {
	const diffs = stages.map((stage) => ({ stage, lines: diffLines(before.bodies[stage], after.bodies[stage]) }));
	const secrets = secretChanges(before, after);

	const [wrapPick, setWrap] = useState<boolean | null>(null);

	// Phones and narrow windows wrap long lines by default instead of scrolling sideways; the switch overrides it.
	const narrow = useSyncExternalStore(
		subscribeNarrow,
		() => window.matchMedia(narrowQuery).matches,
		() => false,
	);

	const wrap = wrapPick ?? narrow;

	const counts = diffs.map(({ stage, lines }) => ({
		stage,
		added: lines?.filter((line) => line.kind === "add").length ?? 0,
		removed: lines?.filter((line) => line.kind === "remove").length ?? 0,
		changed: before.bodies[stage] !== after.bodies[stage],
	}));

	const anyCode = counts.some((count) => count.changed);

	return (
		<div className='flex min-w-0 flex-col gap-4'>
			<div className='flex min-w-0 flex-wrap items-center justify-between gap-2'>
				<ul aria-label='Changed parts' className='flex min-w-0 flex-wrap gap-2'>
					{counts.map((count) => (
						<li key={count.stage}>
							<Chip size='sm' variant={count.changed ? "secondary" : "soft"}>
								{stageNames[count.stage]} script
								{count.changed ? (
									<>
										<span className='text-success font-mono'> +{count.added}</span>
										<span className='text-danger font-mono'> −{count.removed}</span>
									</>
								) : (
									<span className='text-muted'> · no change</span>
								)}
							</Chip>
						</li>
					))}
					<li>
						<Chip size='sm' variant={secrets.length ? "secondary" : "soft"}>
							Secrets{secrets.length ? ` · ${pluralize(secrets.length, "change")}` : " · no change"}
						</Chip>
					</li>
				</ul>
				{anyCode && (
					<Switch size='sm' isSelected={wrap} onChange={setWrap}>
						<Switch.Content>
							<Switch.Control>
								<Switch.Thumb />
							</Switch.Control>
							<Label className='text-xs'>Wrap lines</Label>
						</Switch.Content>
					</Switch>
				)}
			</div>

			{diffs
				.filter(({ stage }) => before.bodies[stage] !== after.bodies[stage])
				.map(({ stage, lines }) => (
					<section key={stage} aria-label={`Changes in the ${stageNames[stage].toLowerCase()} script`} className='border-border min-w-0 overflow-hidden rounded-xl border'>
						<h3 className='border-border bg-surface-secondary flex items-baseline gap-2 border-b px-3 py-1.5 text-xs'>
							<span className='font-medium'>{stageNames[stage]} script</span>
							<span className='text-muted font-mono'>{files[stage]}</span>
						</h3>
						{lines ? <DiffView rows={foldUnchanged(lines)} wrap={wrap} /> : <p className='text-muted p-3 text-sm'>This file is too large to compare here.</p>}
					</section>
				))}

			{secrets.length > 0 && (
				<section aria-label='Secret changes' className='border-border min-w-0 overflow-hidden rounded-xl border'>
					<h3 className='border-border bg-surface-secondary border-b px-3 py-1.5 text-xs'>Secrets</h3>
					<ul className='flex min-w-0 flex-col'>
						{secrets.map((secret) => (
							<li key={secret.name} className='flex min-w-0 items-center gap-2 px-3 py-1.5 text-sm'>
								<span aria-hidden='true' className={cn("w-3 shrink-0 font-mono", secret.change === "added" ? "text-success" : secret.change === "removed" ? "text-danger" : "text-warning")}>
									{secret.change === "added" ? "+" : secret.change === "removed" ? "−" : "~"}
								</span>
								<span className='min-w-0 truncate font-mono text-[0.8125rem]' title={secret.name}>
									{secret.name}
								</span>
								<span className='text-muted shrink-0 text-xs'>{secret.change === "changed" ? "new version" : secret.change} · value hidden</span>
							</li>
						))}
					</ul>
				</section>
			)}

			{counts.every((count) => !count.changed) && secrets.length === 0 && <p className='text-muted text-sm'>No differences.</p>}
		</div>
	);
}

function DiffView({ rows, wrap }: { rows: DiffRow[]; wrap: boolean }) {
	return (
		<ScrollShadow orientation='horizontal' className='max-h-[28rem] overflow-auto [scrollbar-width:thin]'>
			<table className={cn("border-collapse font-mono text-xs", wrap ? "w-full table-fixed" : "w-full")}>
				<tbody>
					{rows.map((row, index) =>
						row.kind === "skip" ? (
							<tr key={index} className='bg-surface-secondary text-muted'>
								<td colSpan={3} className='px-3 py-1'>
									{pluralize(row.count, "unchanged line")}
								</td>
							</tr>
						) : (
							<tr key={index} className={cn(row.kind === "add" && "bg-success-soft", row.kind === "remove" && "bg-danger-soft")}>
								{/* Both number columns always hold something, so a context row doesn't read as a glitch next to an added one. */}
								<td className='text-muted w-10 px-2 text-right align-top tabular-nums select-none'>{row.kind === "add" ? <span className='opacity-40'>·</span> : row.before}</td>
								<td className='text-muted w-10 px-2 text-right align-top tabular-nums select-none'>{row.kind === "remove" ? <span className='opacity-40'>·</span> : row.after}</td>
								<td className={cn("px-2 align-top", wrap ? "break-all whitespace-pre-wrap" : "whitespace-pre")}>
									<span aria-hidden='true' className='inline-block w-3 select-none'>
										{row.kind === "add" ? "+" : row.kind === "remove" ? "−" : " "}
									</span>
									<span className='sr-only'>{row.kind === "add" ? "Added: " : row.kind === "remove" ? "Removed: " : ""}</span>
									{row.text}
								</td>
							</tr>
						),
					)}
				</tbody>
			</table>
		</ScrollShadow>
	);
}
