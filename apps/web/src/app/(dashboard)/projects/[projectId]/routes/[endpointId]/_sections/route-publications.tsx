"use client";

import { useEffect, useMemo, useState } from "react";
import { Button, Card, Chip, Label, ListBox, ScrollShadow, Select } from "@heroui/react";
import { IconCircleCheck, IconCircleDashed, IconRocket, IconTestPipe } from "@tabler/icons-react";
import Link from "next/link";
import { ConfirmDialog } from "@components/ui/confirm-dialog";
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
import { stages, type Publication, type PublishedSource, type RouteWorkspace, type Stage } from "./route-types";

type Side = { label: string; bodies: Record<Stage, string>; secrets: Record<Stage, Record<string, string>> };

const files: Record<Stage, string> = { ingress: "ingress.ts", processing: "processing.ts" };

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

type RoutePublicationsProps = { workspace: RouteWorkspace };

export function RoutePublications({ workspace }: RoutePublicationsProps) {
	const { route, history, savedSource, current, changes, endpointId, can, dirty, busy } = workspace;

	const hasDraft = !route.activePublicationId || (changes?.count ?? 0) > 0;
	const currentVersion = history.find((publication) => publication.id === route.activePublicationId) ?? null;
	const nextVersion = Math.max(0, ...history.map((publication) => publication.version_number)) + 1;
	const publishable = can("code.publish");

	const [selected, setSelected] = useState<string>(hasDraft ? "draft" : (route.activePublicationId ?? ""));
	const [compareWith, setCompareWith] = useState<string>(route.activePublicationId ?? "");
	const [sources, setSources] = useState<Record<string, PublishedSource>>({});
	const [loadFailed, setLoadFailed] = useState(false);
	const [activating, setActivating] = useState<Publication | null>(null);

	const description = "Publishing freezes the scripts and secrets as a numbered version. New events use the current version; events already received keep the version they arrived with.";

	const known = useMemo(() => ({ ...sources, ...(current ? { [current.id]: current } : {}) }), [sources, current]);

	useEffect(() => {
		const missing = [selected, compareWith].filter((id) => id && id !== "draft" && !known[id]);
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
	}, [selected, compareWith, known, endpointId]);

	if (route.forwardGroupId)
		return (
			<Page title='Publications' description={description}>
				<Card>
					<Card.Content className='flex flex-col items-start gap-2 py-6'>
						<p className='font-medium'>This route has no scripts to publish</p>
						<p className='text-muted text-sm'>It forwards every request as received to {route.forwardGroupName ?? "its target group"}.</p>
					</Card.Content>
				</Card>
			</Page>
		);

	if (!savedSource)
		return (
			<Page title='Publications' description={description}>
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

	const changedParts = [...(changes?.stages ?? []).map((stage) => files[stage]), ...(changes?.secrets.length ? [pluralize(changes.secrets.length, "secret")] : [])];

	const sideFor = (id: string): Side | null => (id === "draft" ? draftSide : known[id] ? sideOf(known[id], versionLabel(id)) : null);

	async function activate(publication: Publication) {
		try {
			const result = await api<{ id: string; version: number }>("/endpoints/" + endpointId + "/publications", { method: "PATCH", json: { publicationId: publication.id, expectedVersion: route.version } });
			workspace.setRoute((previous) => ({ ...previous, version: result.version, activePublicationId: result.id }));
			await workspace.reload();
			notify.done(`v${publication.version_number} is current`, { description: "New events use this version." });
		} catch (cause) {
			notify.failed(`Couldn't make v${publication.version_number} current`, { description: cause instanceof Error ? cause.message : undefined });
			throw cause;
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

	if (history.length === 0)
		return (
			<Page title='Publications' description={description}>
				<EmptyState
					title='Nothing published yet'
					description='This route rejects requests until its first version is published. Publishing v1 makes the receiving URL live with the scripts below.'
					icon={<IconRocket aria-hidden='true' />}
					action={
						<div className='flex flex-wrap justify-center gap-2'>
							{can("code.test") && (
								<Link href='?section=test' className='button button--secondary'>
									<IconTestPipe size={18} aria-hidden='true' />
									Run Script test
								</Link>
							)}
							{publishable && (
								<Button isPending={busy} isDisabled={busy} onPress={() => void workspace.publish()}>
									<IconRocket size={18} aria-hidden='true' />
									Publish v1
								</Button>
							)}
						</div>
					}
				>
					<ul aria-label='Ready to publish' className='flex flex-col gap-2'>
						{stages.map((stage) => (
							<li key={stage} className='border-border flex min-w-0 items-center gap-3 rounded-xl border px-3 py-2'>
								<IconCircleCheck size={18} aria-hidden='true' className='text-success shrink-0' />
								<span className='min-w-0 flex-1 truncate text-sm font-medium'>{stage === "ingress" ? "Ingress script" : "Processing script"}</span>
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
			</Page>
		);

	const before = sideFor(compareWith);
	const after = sideFor(selected);
	const selectedPublication = history.find((publication) => publication.id === selected) ?? null;
	const comparable = history.filter((publication) => publication.id !== selected);

	return (
		<Page title='Publications' description={description}>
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
										<span className='text-muted truncate text-xs'>{dirty ? "Unsaved edits in Scripts or Secrets" : changedParts.length ? `Unpublished changes · ${changedParts.join(", ")}` : "Unpublished changes"}</span>
									</button>
								</li>
							)}
							{history.map((publication) => {
								const isCurrent = publication.id === route.activePublicationId;
								const isLatest = publication.id === history[0]?.id;

								return (
									<li key={publication.id} className='group flex min-w-0 items-center gap-1'>
										<button type='button' aria-pressed={selected === publication.id} onClick={() => setSelected(publication.id)} className={cn("flex min-w-0 flex-1 flex-col gap-1 rounded-xl border px-3 py-2 text-left transition-colors", selected === publication.id ? "border-accent bg-accent-soft" : "hover:bg-surface-secondary border-transparent")}>
											<span className='flex min-w-0 items-center gap-2'>
												<span className='min-w-0 flex-1 truncate font-mono text-sm font-medium'>v{publication.version_number}</span>
												{isCurrent && <StatusChip domain='publication' status='current' dot />}
												{publication.archived && <StatusChip domain='publication' status='archived' />}
											</span>
											<span className='text-muted flex min-w-0 items-center gap-1 truncate text-xs'>
												Published <RelativeTime value={publication.created_at} />
											</span>
										</button>
										{publishable && !isCurrent && !publication.archived && (
											<Button size='sm' variant='secondary' className='shrink-0 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 max-lg:hidden' onPress={() => setActivating(publication)}>
												Make current
											</Button>
										)}
										<RowMenu
											label={`Actions for v${publication.version_number}`}
											items={[
												{
													id: "current",
													label: "Make current…",
													isDisabled: !publishable || isCurrent || publication.archived,
													description: isCurrent ? "Already current" : publication.archived ? "Restore it first" : undefined,
													onAction: () => setActivating(publication),
												},
												{
													id: "compare",
													label: "Compare with current",
													isDisabled: isCurrent,
													onAction: () => setSelected(publication.id),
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
					<Card.Header className='flex flex-row flex-wrap items-end justify-between gap-3'>
						<div className='min-w-0'>
							<Card.Title>
								{after?.label ?? (selected === "draft" ? "Draft" : versionLabel(selected))} compared with {versionLabel(compareWith)}
								{compareWith === route.activePublicationId ? " (current)" : ""}
							</Card.Title>
							{selectedPublication ? (
								<Card.Description>
									Published <RelativeTime value={selectedPublication.created_at} />
								</Card.Description>
							) : (
								selected === "draft" && route.activePublicationId && <Card.Description>{dirty ? "Includes unsaved edits" : pluralize(changes?.count ?? 0, "change")}</Card.Description>
							)}
						</div>
						{comparable.length > 0 && (
							<Select variant='secondary' className='w-44' aria-label='Compare with' value={compareWith} onChange={(key) => setCompareWith(String(key ?? ""))}>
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
					<Card.Content className='flex min-w-0 flex-1 flex-col gap-4'>{loadFailed ? <p className='text-muted text-sm'>Couldn&apos;t load this version&apos;s scripts. Choose it again to retry.</p> : !before || !after ? <ListSkeleton label='Loading the comparison…' rows={3} /> : selected === compareWith ? <p className='text-muted text-sm'>This is the version it is compared with. Choose another version on the left.</p> : <Comparison before={before} after={after} />}</Card.Content>
					{selected === "draft" && publishable && (
						<Card.Footer className='border-border flex flex-wrap items-center justify-end gap-3 border-t pt-4'>
							{dirty && <span className='text-muted mr-auto text-xs'>Unsaved edits are saved and included when you publish.</span>}
							<Button isPending={busy} isDisabled={busy} onPress={() => void workspace.publish()}>
								<IconRocket size={18} aria-hidden='true' />
								Publish as v{nextVersion}
							</Button>
						</Card.Footer>
					)}
					{selectedPublication && selectedPublication.id !== route.activePublicationId && !selectedPublication.archived && publishable && (
						<Card.Footer className='border-border flex flex-wrap items-center justify-end gap-3 border-t pt-4'>
							<span className='text-muted mr-auto text-xs'>{currentVersion ? `v${currentVersion.version_number} is current` : "No version is current"}</span>
							<Button variant='secondary' onPress={() => setActivating(selectedPublication)}>
								Make v{selectedPublication.version_number} current
							</Button>
						</Card.Footer>
					)}
				</Card>
			</div>

			{activating && (
				<ConfirmDialog isOpen onClose={() => setActivating(null)} status='accent' title={`Make v${activating.version_number} current?`} confirmLabel={`Make v${activating.version_number} current`} onConfirm={() => activate(activating)}>
					New events use v{activating.version_number}. Events already received keep the version they arrived with. No new version is created.
				</ConfirmDialog>
			)}
		</Page>
	);
}

function Comparison({ before, after }: { before: Side; after: Side }) {
	const diffs = stages.map((stage) => ({ stage, lines: diffLines(before.bodies[stage], after.bodies[stage]) }));
	const secrets = secretChanges(before, after);

	const counts = diffs.map(({ stage, lines }) => ({
		stage,
		added: lines?.filter((line) => line.kind === "add").length ?? 0,
		removed: lines?.filter((line) => line.kind === "remove").length ?? 0,
		changed: before.bodies[stage] !== after.bodies[stage],
	}));

	return (
		<div className='flex min-w-0 flex-col gap-4'>
			<ul aria-label='Changed parts' className='flex min-w-0 flex-wrap gap-2'>
				{counts.map((count) => (
					<li key={count.stage}>
						<Chip size='sm' variant={count.changed ? "secondary" : "soft"} className='font-mono'>
							{files[count.stage]}
							{count.changed ? (
								<>
									<span className='text-success'> +{count.added}</span>
									<span className='text-danger'> −{count.removed}</span>
								</>
							) : (
								<span className='text-muted font-sans'> · no change</span>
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

			{diffs
				.filter(({ stage }) => before.bodies[stage] !== after.bodies[stage])
				.map(({ stage, lines }) => (
					<section key={stage} aria-label={`Changes in ${files[stage]}`} className='border-border min-w-0 overflow-hidden rounded-xl border'>
						<h3 className='border-border bg-surface-secondary border-b px-3 py-1.5 font-mono text-xs'>{files[stage]}</h3>
						{lines ? <DiffView rows={foldUnchanged(lines)} /> : <p className='text-muted p-3 text-sm'>This file is too large to compare here.</p>}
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

function DiffView({ rows }: { rows: DiffRow[] }) {
	return (
		<ScrollShadow orientation='horizontal' className='max-h-[28rem] overflow-auto'>
			<table className='w-full border-collapse font-mono text-xs'>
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
								<td className='text-muted w-10 px-2 text-right align-top tabular-nums select-none'>{row.kind === "add" ? "" : row.before}</td>
								<td className='text-muted w-10 px-2 text-right align-top tabular-nums select-none'>{row.kind === "remove" ? "" : row.after}</td>
								<td className='px-2 align-top whitespace-pre'>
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
