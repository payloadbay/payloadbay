"use client";

import { useCallback, useEffect, useImperativeHandle, useMemo, useState, type ClipboardEvent, type CSSProperties, type FormEvent, type ReactNode, type Ref } from "react";
import { Button, Card, Checkbox, Chip, Form, Label, ListBox, Modal, SearchField, Select, TextField } from "@heroui/react";
import Link from "next/link";
import { PlainInput, PlainTextArea } from "@components/ui/plain-input";
import { IconEye, IconEyeOff, IconKey, IconPlus } from "@tabler/icons-react";
import { DialogFooter } from "@components/ui/dialog-form";
import { ConfirmDialog } from "@components/ui/confirm-dialog";
import { RotateSecretDialog } from "@components/rotate-secret-dialog";
import { EmptyState } from "@components/ui/page-state";
import { ResourceTable } from "@components/ui/resource-table";
import { RelativeTime } from "@components/ui/relative-time";
import { RowMenu, type RowMenuItem } from "@components/ui/row-menu";
import { Segment } from "@components/ui/segment";
import { api } from "@lib/api-client";
import { notify } from "@lib/feedback";
import { formatRelative, formatUntil, pluralize } from "@lib/format";

type ScopeType = "instance" | "organization" | "workspace" | "project";

/** A route that reads a secret version, as `GET /secrets` reports it. */
type SecretUse = {
	endpoint_id: string;
	endpoint_name: string;
	project_id: string;
	draft: boolean;
	current: boolean;
	/** The route runs a newer version and accepts this one as well until then. */
	accepts_until?: string | null;
};

type Version = {
	id: string;
	name: string;
	version: number;
	scope_type?: ScopeType;
	scope_id?: string;
	revoked_at: string | null;
	used_by?: SecretUse[];
	created_at?: string | null;
	created_by_name?: string | null;
	note?: string | null;
	/** Whether the user may rotate and revoke it where it is stored. */
	can_manage?: boolean;
	/** Set while routes still accept this version after a rotation. */
	overlap?: { until: string; last_used_at: string | null } | null;
};

type Stage = "ingress" | "processing";

type StageBindings = Record<Stage, Record<string, string>>;

const stageList: Stage[] = ["ingress", "processing"];

const stageLabels: Record<Stage, { title: string; description: string }> = {
	ingress: { title: "Ingress", description: "Checks requests, such as signatures" },
	processing: { title: "Processing", description: "Calls APIs when delivering" },
};

const scopeNames: Record<ScopeType, string> = {
	instance: "the instance",
	organization: "the organization",
	workspace: "the workspace",
	project: "this project",
};

/** `KEY=value` at the start of a line, optionally after `export` or comments. */
const environmentLine = /^\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=/m;

const keyPattern = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/;

/** Opens the dialogs from outside, for pages that put New secret and Import .env in their header. */
export type SecretBindingsHandle = {
	/** Opens New secret, optionally with the key filled in (a script reads it but it isn't set yet). */
	openCreate: (name?: string) => void;
};

type SecretBindingsProps = {
	ref?: Ref<SecretBindingsHandle>;
	/** Keys that changed in the unpublished draft; they get a Draft chip. */
	draftKeys?: string[];
	/** Route mode: one key per stage. Without it, `bindings` is a single set (notification modules). */
	availability?: { bindings: StageBindings; onChange: (bindings: StageBindings) => void };
	projectId?: string;
	scope?: { type: ScopeType; id: string };
	bindings: Record<string, string>;
	/** The new bindings. Not needed with `store`, which binds nothing. */
	onChange?: (bindings: Record<string, string>) => void;
	canUse: boolean;
	canManage: boolean;
	disabled: boolean;
	/** Shown under the table, such as the draft's save state. */
	footer?: ReactNode;
	/** The route this table belongs to, so "Used by" can name the other routes. */
	currentEndpointId?: string;
	/** A rotation changed the route on the server: its current version and both drafts. */
	onRotated?: () => Promise<void> | void;
	/** Inventory of one scope's stored secrets, without binding them to anything (the Secrets page of a project, workspace or organization). */
	store?: boolean;
	/** Renders only the dialogs, so another page can open New secret through the handle. */
	dialogsOnly?: boolean;
};

type Row = {
	/** The key scripts read: `ctx.secrets.KEY`. */
	key: string;
	/** The bound version, or the newest one for a secret not on this route yet. */
	version?: Version;
	/** The bound version id, kept when the version isn't visible. */
	boundId?: string;
	stages: Stage[];
	bound: boolean;
	newer?: Version;
};

/**
 * The secrets a script can read, in one table: where each is stored, which stage reads it
 * and which version. Values are write-only: visible while typing, never read back.
 */
export function SecretBindings({ ref, draftKeys = [], availability, projectId, scope, bindings, onChange, canUse, canManage, disabled, footer, currentEndpointId, onRotated, store = false, dialogsOnly = false }: SecretBindingsProps) {
	const scopeType = scope?.type ?? "project";
	const scopeId = scope?.id ?? projectId;

	const [versions, setVersions] = useState<Version[]>([]);
	const [loaded, setLoaded] = useState(false);
	const [query, setQuery] = useState("");
	const [busy, setBusy] = useState(false);

	const [creating, setCreating] = useState<{ name?: string; rebind?: Row } | null>(null);
	const [name, setName] = useState("");
	const [value, setValue] = useState("");
	const [showValue, setShowValue] = useState(false);
	const [nameError, setNameError] = useState("");
	const [valueError, setValueError] = useState("");
	const [selectedStages, setSelectedStages] = useState<Record<Stage, boolean>>({ ingress: true, processing: true });

	const [note, setNote] = useState("");
	const [mode, setMode] = useState<"one" | "env">("one");
	const [environmentText, setEnvironmentText] = useState("");

	/** Notification modules bind one secret at a time, so only routes and scopes offer a whole .env file. */
	const canImport = Boolean(availability || store) && !creating?.rebind;

	const [binding, setBinding] = useState<{ versionId: string; key: string } | null>(null);
	const [bindingError, setBindingError] = useState("");
	const [availabilityFor, setAvailabilityFor] = useState<Row | null>(null);
	const [revoking, setRevoking] = useState<Version | null>(null);
	const [rotating, setRotating] = useState<{ version: Version; switchOnly: boolean } | null>(null);
	const [ending, setEnding] = useState<Version | null>(null);
	const [deletingKey, setDeletingKey] = useState<string | null>(null);

	const fetchVersions = useCallback(() => api<Version[]>("/secrets?scopeType=" + scopeType + "&scopeId=" + scopeId), [scopeType, scopeId]);

	const load = useCallback(async () => {
		try {
			setVersions(await fetchVersions());
		} catch (cause) {
			notify.failed("Couldn't load secrets", { description: cause instanceof Error ? cause.message : undefined });
		} finally {
			setLoaded(true);
		}
	}, [fetchVersions]);

	useEffect(() => {
		if (!canUse && !canManage) return;
		let active = true;

		fetchVersions().then(
			(rows) => {
				if (!active) return;
				setVersions(rows);
				setLoaded(true);
			},
			(cause) => {
				if (!active) return;
				setLoaded(true);
				notify.failed("Couldn't load secrets", { description: cause instanceof Error ? cause.message : undefined });
			},
		);

		return () => {
			active = false;
		};
	}, [fetchVersions, canUse, canManage]);

	// An overlap ends on time without anyone doing something; the list follows at that moment.
	useEffect(() => {
		const ends = versions.flatMap((version) => [version.overlap?.until, ...(version.used_by ?? []).map((use) => use.accepts_until)]).filter((until) => until !== null && until !== undefined);
		if (!ends.length) return;
		const next = Math.min(...ends.map((until) => new Date(until).getTime()));
		const timer = window.setTimeout(() => void load(), Math.max(1000, next - Date.now() + 1000));

		return () => window.clearTimeout(timer);
	}, [versions, load]);

	/** The row as of the latest load, so the confirmation names a use of the old value that happened after the page opened. */
	const endingNow = ending && (versions.find((version) => version.id === ending.id && version.overlap) ?? ending);

	const stageBindings: StageBindings = useMemo(() => availability?.bindings ?? { ingress: bindings, processing: {} }, [availability, bindings]);

	const rows = useMemo(() => {
		const latest = new Map<string, Version>();
		for (const version of versions) if (!version.revoked_at && (latest.get(version.name)?.version ?? 0) < version.version) latest.set(version.name, version);

		const keys = [...new Set([...Object.keys(stageBindings.ingress), ...Object.keys(stageBindings.processing)])].sort();
		const boundIds = new Set([...Object.values(stageBindings.ingress), ...Object.values(stageBindings.processing)]);

		const result: Row[] = keys.map((key) => {
			const boundId = stageBindings.ingress[key] ?? stageBindings.processing[key];
			const version = versions.find((item) => item.id === boundId);
			const newest = version ? latest.get(version.name) : undefined;

			return {
				key,
				version,
				boundId,
				stages: stageList.filter((stage) => key in stageBindings[stage]),
				bound: true,
				newer: newest && version && newest.version > version.version ? newest : undefined,
			};
		});

		for (const version of latest.values())
			if (!versions.some((item) => item.name === version.name && boundIds.has(item.id)) && !keys.includes(version.name))
				result.push({
					key: version.name,
					version,
					stages: [],
					bound: false,
				});

		return result;
	}, [versions, stageBindings]);

	const visibleRows = rows.filter((row) => row.key.toLowerCase().includes(query.trim().toLowerCase()));

	useImperativeHandle(ref, () => ({
		openCreate: (prefillName?: string) => openCreate(prefillName ? { name: prefillName } : undefined),
	}));

	if (!canUse && !canManage) return null;

	function setStageBindings(next: StageBindings) {
		if (availability) availability.onChange(next);
		else onChange?.(next.ingress);
	}

	function bindKey(key: string, versionId: string, stagesToBind: Stage[]) {
		const next: StageBindings = { ingress: { ...stageBindings.ingress }, processing: { ...stageBindings.processing } };
		for (const stage of stageList) {
			if (stagesToBind.includes(stage)) next[stage][key] = versionId;
			else delete next[stage][key];
		}

		setStageBindings(next);
	}

	function remove(row: Row) {
		const next: StageBindings = { ingress: { ...stageBindings.ingress }, processing: { ...stageBindings.processing } };
		for (const stage of stageList) delete next[stage][row.key];
		setStageBindings(next);
	}

	function addToRoute(row: Row) {
		if (!row.version) return;
		if (!keyPattern.test(row.key)) {
			setBindingError("");
			setBinding({ versionId: row.version.id, key: "" });
			setSelectedStages({ ingress: true, processing: true });

			return;
		}

		if (availability) {
			setSelectedStages({ ingress: true, processing: true });
			setAvailabilityFor(row);
		} else bindKey(row.key, row.version.id, ["ingress"]);
	}

	function openCreate(prefill?: { name?: string; rebind?: Row }) {
		setName(prefill?.name ?? "");
		setValue("");
		setShowValue(false);
		setNote("");
		setMode("one");
		setEnvironmentText("");
		setNameError("");
		setValueError("");
		setSelectedStages({ ingress: true, processing: true });
		setCreating(prefill ?? {});
	}

	function closeCreate() {
		if (busy) return;
		setCreating(null);
		setValue("");
		setEnvironmentText("");
		setShowValue(false);
	}

	/** Lines pasted from a .env file into the key field are meant as an import, not as one long name. */
	function changeName(next: string) {
		setNameError("");
		if (canImport && environmentLine.test(next)) {
			setEnvironmentText(next);
			setName("");
			setMode("env");
		} else setName(next);
	}

	/** A single line input drops line breaks on paste, so a .env block is read from the clipboard event instead. */
	function pasteName(event: ClipboardEvent<HTMLInputElement>) {
		const text = event.clipboardData.getData("text");
		if (!canImport || !environmentLine.test(text)) return;
		event.preventDefault();
		changeName(text);
	}

	async function create(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const trimmed = name.trim();
		const nameProblem = !trimmed ? "Name the secret." : availability && !keyPattern.test(trimmed) ? "Use letters, digits and underscores, starting with a letter." : "";
		const valueProblem = value ? "" : "Enter the value.";
		setNameError(nameProblem);
		setValueError(valueProblem);
		if (nameProblem || valueProblem) return;

		setBusy(true);
		try {
			const secret = await api<Version>("/secrets", {
				method: "POST",
				json: {
					scope: { type: scopeType, id: scopeId },
					name: trimmed,
					value,
					note: note.trim() || undefined,
				},
			});
			await load();
			const rebind = creating?.rebind;
			setValue("");
			setShowValue(false);
			setCreating(null);
			// A route switches to the new value in its draft; the page saves it and says it isn't live until published.
			if (!store && canUse && rebind?.bound) bindKey(rebind.key, secret.id, rebind.stages);
			else if (!store && canUse && !rebind) bindKey(trimmed, secret.id, availability ? stageList.filter((stage) => selectedStages[stage]) : ["ingress"]);
			else if (rebind) {
				const routes = (rebind.version?.used_by ?? []).length;
				notify.done(`${trimmed} v${secret.version} created`, { description: routes ? `${pluralize(routes, "route")} keep using v${rebind.version?.version} until they switch to v${secret.version} and publish.` : undefined });
			}
		} catch (cause) {
			notify.failed(`Couldn't create ${trimmed}`, { description: cause instanceof Error ? cause.message : undefined });
		} finally {
			setBusy(false);
		}
	}

	async function importEnvironment(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		setBusy(true);
		try {
			const imported = await api<Version[]>("/secrets/import", { method: "POST", json: { scope: { type: scopeType, id: scopeId }, source: environmentText } });
			const chosen = stageList.filter((stage) => selectedStages[stage]);
			const next: StageBindings = { ingress: { ...stageBindings.ingress }, processing: { ...stageBindings.processing } };
			for (const secret of imported) for (const stage of chosen) next[stage][secret.name] = secret.id;
			setEnvironmentText("");
			setCreating(null);
			await load();
			// On a route the page confirms the draft change; elsewhere nothing else reports the import.
			if (!store && canUse) setStageBindings(next);
			else notify.done(`Imported ${pluralize(imported.length, "secret")}`);
		} catch (cause) {
			notify.failed("Couldn't import the secrets", { description: cause instanceof Error ? cause.message : undefined });
		} finally {
			setBusy(false);
		}
	}

	function bind(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (!binding) return;
		if (!keyPattern.test(binding.key)) {
			setBindingError("Use letters, digits and underscores, starting with a letter.");

			return;
		}

		bindKey(binding.key, binding.versionId, availability ? stageList.filter((stage) => selectedStages[stage]) : ["ingress"]);
		setBinding(null);
	}

	async function revoke(version: Version) {
		try {
			await api("/secrets/" + version.id, { method: "DELETE" });
			await load();
			notify.done(`${version.name} v${version.version} revoked`);
		} catch (cause) {
			notify.failed(`Couldn't revoke ${version.name} v${version.version}`, { description: cause instanceof Error ? cause.message : undefined });
			throw cause;
		}
	}

	/** Ends the overlap on every route at once; from then on only the newer value is accepted. */
	async function endOverlap(version: Version) {
		try {
			await api(`/secrets/${version.id}/overlap`, { method: "DELETE" });
			await load();
			notify.done(`${version.name} v${version.version} is no longer accepted`);
		} catch (cause) {
			notify.failed(`Couldn't stop accepting ${version.name} v${version.version}`, { description: cause instanceof Error ? cause.message : undefined });
			throw cause;
		}
	}

	/** Deleting a secret revokes every version of its key in this scope; values can't come back. */
	async function deleteSecret(key: string) {
		const live = versionsOf(key).filter((version) => !version.revoked_at);
		try {
			for (const version of live) await api("/secrets/" + version.id, { method: "DELETE" });
			await load();
			notify.done(`${key} deleted`);
		} catch (cause) {
			await load();
			notify.failed(`Couldn't delete ${key}`, { description: cause instanceof Error ? cause.message : undefined });
			throw cause;
		}
	}

	/** Every version of the secret a row shows, newest first. */
	const historyOf = (version: Version) => versions.filter((item) => item.name === version.name && item.scope_type === version.scope_type && item.scope_id === version.scope_id).sort((left, right) => right.version - left.version);

	/** Older versions still accepted after a rotation: by this route, or by any route on a scope's Secrets page. */
	function overlapsOf(row: Row) {
		if (!row.version) return [];

		return historyOf(row.version).flatMap((version) => {
			const uses = (version.used_by ?? []).filter((use) => use.accepts_until && (!currentEndpointId || use.endpoint_id === currentEndpointId));
			const until = currentEndpointId ? uses[0]?.accepts_until : (version.overlap?.until ?? uses[0]?.accepts_until);

			return until ? [{ version, until }] : [];
		});
	}

	/** Versions of a key stored in this scope, the ones this page can delete. */
	function versionsOf(key: string) {
		return versions.filter((version) => version.name === key && (!version.scope_type || (version.scope_type === scopeType && (!version.scope_id || version.scope_id === scopeId))));
	}

	async function copyReference(key: string) {
		try {
			await navigator.clipboard.writeText(`ctx.secrets.${key}`);
			notify.done("Reference copied");
		} catch {
			notify.failed("Couldn't copy the reference");
		}
	}

	const locked = disabled || busy;

	function menuItems(row: Row, withAdd = true): RowMenuItem[] {
		const items: RowMenuItem[] = [];

		if (withAdd && !store && !row.bound && canUse)
			items.push({
				id: "add",
				label: "Add to this route…",
				isDisabled: locked || !row.version,
				onAction: () => addToRoute(row),
			});
		// The inventory of one scope changes only what that scope stores; inherited keys are managed where they live.
		const ownScope = !store || !row.version?.scope_type || (row.version.scope_type === scopeType && (!row.version.scope_id || row.version.scope_id === scopeId));
		const history = row.version ? historyOf(row.version) : [];
		if (canManage && row.version?.can_manage && ownScope)
			items.push({
				id: "rotate",
				label: "Rotate value…",
				description: "Creates a new version",
				isDisabled: locked,
				// A notification module has no routes to switch: its new version is bound here and goes live with the next publish.
				onAction: () => (availability || store ? setRotating({ version: history[0], switchOnly: false }) : openCreate({ name: row.version!.name, rebind: row })),
			});
		if (store && row.version?.can_manage && ownScope && canUse && !history[0].revoked_at && history.slice(1).some((version) => (version.used_by ?? []).some((use) => use.current || use.draft)))
			items.push({
				id: "switch",
				label: `Switch routes to v${history[0].version}…`,
				description: "Some still use an older version",
				isDisabled: locked,
				onAction: () => setRotating({ version: history[0], switchOnly: true }),
			});
		for (const { version } of overlapsOf(row))
			if (version.can_manage)
				items.push({
					id: "end-overlap-" + version.version,
					label: `Stop accepting v${version.version} now…`,
					description: version.overlap?.last_used_at ? `Last used ${formatRelative(version.overlap.last_used_at)}` : "Not used since the rotation",
					isDisabled: busy,
					onAction: () => {
						setEnding(version);
						void load();
					},
				});
		if (row.bound) items.push({ id: "copy", label: "Copy reference", onAction: () => void copyReference(row.key) });
		if (row.bound && availability && canUse)
			items.push({
				id: "availability",
				label: "Change availability…",
				isDisabled: locked,
				onAction: () => (setSelectedStages({ ingress: row.stages.includes("ingress"), processing: row.stages.includes("processing") }), setAvailabilityFor(row)),
			});
		if (row.bound && row.newer && canUse)
			items.push({
				id: "newer",
				label: `Use v${row.newer.version}`,
				description: "The newest value",
				isDisabled: locked,
				onAction: () => bindKey(row.key, row.newer!.id, row.stages),
			});
		if (row.bound && canUse)
			items.push({
				id: "remove",
				label: "Remove from this route",
				description: "A draft change; the value stays stored",
				isDisabled: locked,
				onAction: () => remove(row),
			});
		if (canManage && row.version && ownScope && !row.version.revoked_at)
			items.push({
				id: "revoke",
				label: `Revoke v${row.version.version}…`,
				danger: true,
				isDisabled: locked,
				onAction: () => setRevoking(row.version!),
			});
		if (canManage && row.version && versionsOf(row.version.name).some((version) => !version.revoked_at))
			items.push({
				id: "delete",
				label: "Delete secret…",
				description: "Revokes every version",
				danger: true,
				isDisabled: locked,
				onAction: () => setDeletingKey(row.version!.name),
			});

		return items;
	}

	const storedIn = (row: Row) => (row.version?.scope_type ? `Stored in ${scopeNames[row.version.scope_type]}` : "Stored in this project");

	/** Routes that read a version, other than this one: "Used by Billing hook, Stripe hook". */
	const otherUses = (version?: Version) => (version?.used_by ?? []).filter((use) => use.endpoint_id !== currentEndpointId && (use.current || use.draft));

	const usedBy = (version?: Version) => {
		const uses = otherUses(version);
		if (!uses.length) return currentEndpointId ? "" : "Not used by any route";
		const names = uses.slice(0, 2).map((use) => use.endpoint_name);
		const more = uses.length > 2 ? ` and ${uses.length - 2} more` : "";

		return `${currentEndpointId ? "Also used by" : "Used by"} ${names.join(", ")}${more}`;
	};

	/** Routes whose current version needs this secret; revoking it would break them, so it's blocked until they move off it. */
	const liveUses = (list: Version[]) => list.flatMap((version) => (version.used_by ?? []).filter((use) => use.current).map((use) => ({ ...use, version: version.version })));

	const routeLinks = (uses: (SecretUse & { version?: number })[]) => (
		<ul className='flex flex-col gap-1'>
			{uses.map((use) => (
				<li key={use.endpoint_id + (use.version ?? "")}>
					<Link href={`/projects/${use.project_id}/routes/${use.endpoint_id}?section=secrets`} className='link'>
						{use.endpoint_name}
					</Link>
					<span className='text-muted'>
						{use.version ? ` · v${use.version}` : ""}
						{use.current ? " · current version" : use.draft ? " · draft" : use.accepts_until ? ` · accepts it until ${formatUntil(use.accepts_until)}` : ""}
					</span>
				</li>
			))}
		</ul>
	);

	const overlapText = (version: Version, until: string) => `v${version.version} accepted until ${formatUntil(until)}`;

	const changedBy = (version?: Version) => (version?.created_by_name ? `by ${version.created_by_name}` : "");

	/** When the value last changed: "Rotated 2 hr ago", or "Added" for a first version. */
	const changedText = (version: Version) => (version.created_at ? `${version.version > 1 ? "Rotated" : "Added"} ${formatRelative(version.created_at)} ${changedBy(version)}`.trim() : "");

	const changedCell = (row: Row) =>
		row.version?.created_at ? (
			<span className='flex min-w-0 flex-col'>
				<span className='truncate text-[0.8125rem]'>
					{row.version.version > 1 ? "Rotated" : "Added"} <RelativeTime key={row.version.created_at} value={row.version.created_at} />
				</span>
				<span className='text-muted truncate text-xs' title={changedBy(row.version) || undefined}>
					{changedBy(row.version)}
				</span>
			</span>
		) : (
			<span className='text-muted text-xs'>Not recorded</span>
		);

	const versionCell = (row: Row) =>
		row.version ? (
			<span className='flex min-w-0 flex-col'>
				<span className='flex min-w-0 items-center gap-2'>
					<span className='font-mono text-[0.8125rem]'>v{row.version.version}</span>
					{row.version.revoked_at && (
						<Chip size='sm' variant='soft' color='danger'>
							Revoked
						</Chip>
					)}
					{row.newer && <span className='text-muted truncate text-xs'>v{row.newer.version} available</span>}
				</span>
				{overlapsOf(row).map(({ version, until }) => (
					<span key={version.id} className='text-warning truncate text-xs' title={overlapText(version, until)}>
						{overlapText(version, until)}
					</span>
				))}
			</span>
		) : (
			<span className='text-muted text-xs'>Not available</span>
		);

	const stageCell = (row: Row) =>
		row.bound ? (
			<span className='flex min-w-0 flex-wrap gap-1'>
				{row.stages.map((stage) => (
					<Chip key={stage} size='sm' variant='soft' color='accent'>
						{stageLabels[stage].title}
					</Chip>
				))}
			</span>
		) : (
			<span className='text-muted text-xs'>Not on this route</span>
		);

	const stageCheckboxes = (
		<fieldset className='flex min-w-0 flex-col gap-2'>
			<legend className='mb-2 text-sm font-medium'>Available in</legend>
			<div className='grid min-w-0 gap-2 sm:grid-cols-2'>
				{stageList.map((stage) => (
					<Checkbox key={stage} variant='secondary' isSelected={selectedStages[stage]} isDisabled={busy || !canUse} onChange={(enabled) => setSelectedStages((previous) => ({ ...previous, [stage]: enabled }))} className='border-border data-[selected=true]:border-accent flex min-w-0 items-start rounded-2xl border p-3'>
						<Checkbox.Content className='items-start'>
							<Checkbox.Control className='mt-0.5'>
								<Checkbox.Indicator />
							</Checkbox.Control>
							<span className='flex min-w-0 flex-col'>
								<span className='text-sm font-medium'>{stageLabels[stage].title}</span>
								<span className='text-muted text-xs'>{stageLabels[stage].description}</span>
							</span>
						</Checkbox.Content>
					</Checkbox>
				))}
			</div>
		</fieldset>
	);

	const routeMode = Boolean(availability);
	const tableRows = routeMode ? visibleRows.filter((row) => row.bound) : visibleRows;
	const storedRows = rows.filter((row) => !row.bound);
	const routeEmpty = routeMode && loaded && !query && rows.every((row) => !row.bound);

	const createButtons = canManage && (
		<Button isDisabled={locked} onPress={() => openCreate()}>
			<IconPlus size={18} aria-hidden='true' />
			New secret
		</Button>
	);

	const storedCard = (
		<Card className='min-w-0'>
			<Card.Header>
				<Card.Title>Stored secrets</Card.Title>
				<Card.Description>Not yet available to this route</Card.Description>
			</Card.Header>
			<Card.Content className='flex min-w-0 flex-1 flex-col gap-1'>
				{storedRows.length ? (
					<ul aria-label='Stored secrets' className='divide-separator flex min-w-0 flex-col divide-y'>
						{storedRows.map((row) => {
							const items = menuItems(row, false);

							return (
								<li key={row.key} className='flex min-w-0 items-center gap-3 py-2'>
									<IconKey size={18} aria-hidden='true' className='text-muted shrink-0' />
									<span className='flex min-w-0 flex-1 flex-col'>
										<span className='truncate font-mono text-[0.8125rem]' title={row.key}>
											{row.key}
										</span>
										<span className='text-muted truncate text-xs'>
											{row.version ? `v${row.version.version} · ` : ""}
											{storedIn(row)}
										</span>
										{row.version?.created_at && (
											<span className='text-muted truncate text-xs' title={changedText(row.version)}>
												{changedText(row.version)}
											</span>
										)}
									</span>
									{canUse && (
										<Button size='sm' variant='secondary' isDisabled={locked || !row.version} onPress={() => addToRoute(row)} aria-label={`Add ${row.key} to this route`}>
											Add
										</Button>
									)}
									{items.length > 0 && <RowMenu label={`Actions for ${row.key}`} items={items} />}
								</li>
							);
						})}
					</ul>
				) : (
					<p className='text-muted text-sm'>Nothing stored in this project yet.</p>
				)}
				{storedRows.length > 0 && canUse && <p className='text-muted mt-auto pt-2 text-xs'>Adding picks the stages and goes into this route&apos;s draft.</p>}
			</Card.Content>
		</Card>
	);

	return (
		<>
			{dialogsOnly ? null : routeEmpty ? (
				<div className={storedRows.length ? "grid min-w-0 items-stretch gap-4 lg:grid-cols-[minmax(0,1fr)_380px]" : "min-w-0"}>
					<Card className='min-w-0 justify-center'>
						<EmptyState
							bare
							title='No secrets yet'
							description={
								<>
									Keep API tokens and signing keys out of script code. Scripts read them as <code className='font-mono text-xs'>ctx.secrets.NAME</code>.
								</>
							}
							icon={<IconKey aria-hidden='true' />}
							action={canManage && !ref ? <div className='flex flex-wrap justify-center gap-2'>{createButtons}</div> : undefined}
						/>
						{footer && <Card.Footer className='flex-col items-stretch'>{footer}</Card.Footer>}
					</Card>
					{storedRows.length > 0 && storedCard}
				</div>
			) : (
				<>
					<Card className='min-w-0'>
						{!routeMode && !store && (
							<Card.Header className='flex flex-row flex-wrap items-start justify-between gap-3'>
								<div className='min-w-0 flex-[1_1_14rem]'>
									<Card.Title>Secrets for this channel</Card.Title>
									<Card.Description>
										Scripts read them as <code className='font-mono text-xs'>ctx.secrets.NAME</code>
									</Card.Description>
								</div>
								<div className='flex flex-wrap items-center gap-2'>{createButtons}</div>
							</Card.Header>
						)}
						<Card.Content className='flex min-w-0 flex-col gap-3'>
							{rows.length > 6 && (
								<SearchField aria-label='Search secrets' value={query} onChange={setQuery} className='w-full sm:max-w-xs'>
									<SearchField.Group>
										<SearchField.SearchIcon />
										<SearchField.Input placeholder='Search secrets…' />
										<SearchField.ClearButton />
									</SearchField.Group>
								</SearchField>
							)}
							<ResourceTable<Row>
								label='Secret inventory'
								rows={tableRows}
								isLoading={!loaded}
								getId={(row) => row.key + (row.bound ? "" : ":unbound")}
								columns={[
									{
										id: "secret",
										label: "Secret",
										render: (row) => (
											<span className='flex min-w-0 flex-col'>
												<span className='flex min-w-0 items-center gap-2'>
													<span className='min-w-0 truncate font-mono text-[0.8125rem]' title={row.key}>
														{row.key}
													</span>
													{draftKeys.includes(row.key) && (
														<Chip size='sm' variant='soft' color='warning' className='shrink-0'>
															Draft
														</Chip>
													)}
												</span>
												<span className='text-muted truncate text-xs' title={usedBy(row.version) || undefined}>
													{[storedIn(row), usedBy(row.version)].filter(Boolean).join(" · ")}
												</span>
												{row.version?.note && (
													<span className='text-muted truncate text-xs' title={row.version.note}>
														{row.version.note}
													</span>
												)}
											</span>
										),
									},
									...(availability
										? [
												{
													id: "stages",
													label: "Available in",
													width: 184,
													render: stageCell,
												},
											]
										: []),
									{
										id: "version",
										label: "Version",
										width: 232,
										render: versionCell,
									},
									{
										id: "changed",
										label: "Last rotated",
										width: 168,
										render: changedCell,
									},
								]}
								renderMenu={(row) => {
									const items = menuItems(row);

									return items.length ? <RowMenu label={`Actions for ${row.key}`} items={items} /> : null;
								}}
								mobile={(row) => ({
									leading: <IconKey size={18} aria-hidden='true' className='text-muted' />,
									title: <span className='font-mono text-[0.8125rem]'>{row.key}</span>,
									meta: row.version ? `v${row.version.version}` : undefined,
									detail: (
										<span className='flex min-w-0 flex-col'>
											<span className='truncate'>{store ? usedBy(row.version) : row.bound ? (availability ? row.stages.map((stage) => stageLabels[stage].title).join(" · ") : storedIn(row)) : "Not on this route"}</span>
											{row.version?.created_at && <span className='truncate'>{changedText(row.version)}</span>}
											{row.version?.note && <span className='truncate'>{row.version.note}</span>}
											{overlapsOf(row).map(({ version, until }) => (
												<span key={version.id} className='text-warning truncate'>
													{overlapText(version, until)}
												</span>
											))}
										</span>
									),
								})}
								empty={query ? <p className='text-muted py-6 text-center text-sm'>No secrets match “{query}”.</p> : <EmptyState bare title='No secrets yet' description={canManage ? "Create one, or paste a whole .env file." : "Ask a project admin to create one."} icon={<IconKey aria-hidden='true' />} />}
							/>
							{footer}
						</Card.Content>
					</Card>
					{routeMode && storedRows.length > 0 && storedCard}
				</>
			)}

			<Modal isOpen={creating !== null} onOpenChange={(open) => !open && closeCreate()}>
				<Modal.Backdrop>
					<Modal.Container placement='auto' size='md'>
						<Modal.Dialog className='max-h-[calc(100dvh-2rem)] overflow-y-auto'>
							<Modal.CloseTrigger />
							<Modal.Header>
								<Modal.Heading>{creating?.rebind ? `Rotate ${creating.rebind.version?.name ?? creating.rebind.key}` : "New secret"}</Modal.Heading>
							</Modal.Header>
							<Form id='new-secret-form' onSubmit={mode === "env" ? importEnvironment : create} autoComplete='off' validationBehavior='aria'>
								<Modal.Body className='flex flex-col gap-4'>
									{canImport && (
										<Segment
											label='How to add secrets'
											value={mode}
											onChange={(next) => setMode(next as "one" | "env")}
											items={[
												{ id: "one", label: "One secret", isDisabled: busy },
												{ id: "env", label: "From .env", isDisabled: busy },
											]}
										/>
									)}
									{mode === "env" ? (
										<div className='flex flex-col gap-1.5'>
											<Label htmlFor='environment-secret-import'>Environment text</Label>
											<PlainTextArea id='environment-secret-import' aria-label='Environment text' variant='secondary' value={environmentText} onChange={(event) => setEnvironmentText(event.target.value)} autoComplete='off' spellCheck={false} className='min-h-48 font-mono' />
											<p className='text-muted text-xs'>KEY=value lines, up to 256 KiB in total and 8 KiB per value. Existing keys get a new version.</p>
										</div>
									) : (
										<>
											<TextField value={name} onChange={changeName} isDisabled={busy || Boolean(creating?.rebind)} isInvalid={Boolean(nameError)}>
												<Label>Secret key</Label>
												<PlainInput variant='secondary' className='font-mono' spellCheck={false} placeholder='API_KEY' onPaste={pasteName} />
												<p className={nameError ? "text-danger min-h-4 text-xs" : "text-muted min-h-4 truncate text-xs"}>{nameError || (name.trim() ? `Read as ctx.secrets.${name.trim()}` : "")}</p>
											</TextField>
											{/* Multi line, so private keys and service account JSON keep their line breaks; masked until shown. */}
											<TextField value={value} onChange={(next) => (setValue(next), setValueError(""))} isDisabled={busy} isInvalid={Boolean(valueError)}>
												<span className='flex items-center justify-between gap-2'>
													<Label>Secret value</Label>
													<Button size='sm' variant='ghost' aria-label={showValue ? "Hide value" : "Show value"} onPress={() => setShowValue((shown) => !shown)}>
														{showValue ? <IconEyeOff size={16} aria-hidden='true' /> : <IconEye size={16} aria-hidden='true' />}
														{showValue ? "Hide" : "Show"}
													</Button>
												</span>
												<PlainTextArea mono rows={3} autoComplete='off' className='font-mono' style={showValue ? undefined : ({ WebkitTextSecurity: "disc" } as CSSProperties)} />
												<p className={valueError ? "text-danger min-h-4 text-xs" : "text-muted min-h-4 text-xs"}>{valueError || "You can't see the value again after saving."}</p>
											</TextField>
											<TextField value={note} onChange={setNote} isDisabled={busy} maxLength={200}>
												<Label>Note (optional)</Label>
												<PlainInput placeholder='Stripe dashboard, live mode' />
											</TextField>
										</>
									)}
									{availability && !creating?.rebind && canUse && stageCheckboxes}
									<p className='text-muted text-xs'>Stored in {scopeNames[scopeType]}.</p>
								</Modal.Body>
								<DialogFooter submitLabel={mode === "env" ? "Import secrets" : creating?.rebind ? "Create new version" : "Create secret"} form='new-secret-form' busy={busy} isDisabled={mode === "env" && !environmentText.trim()} onCancel={closeCreate} />
							</Form>
						</Modal.Dialog>
					</Modal.Container>
				</Modal.Backdrop>
			</Modal>

			{rotating && (
				<RotateSecretDialog
					secret={historyOf(rotating.version)[0] ?? rotating.version}
					switchOnly={rotating.switchOnly}
					currentEndpointId={currentEndpointId}
					onClose={() => setRotating(null)}
					onChanged={async () => {
						await Promise.all([load(), onRotated?.()]);
					}}
				/>
			)}

			{endingNow && (
				<ConfirmDialog isOpen onClose={() => setEnding(null)} status='warning' title={`Stop accepting ${endingNow.name} v${endingNow.version}?`} confirmLabel={`Stop accepting v${endingNow.version}`} onConfirm={() => endOverlap(endingNow)}>
					<div className='flex flex-col gap-2'>
						<p>Requests still signed with the old value are rejected from now on. Check that the provider already uses the new one.</p>
						<p>{endingNow.overlap?.last_used_at ? `The old value was last used ${formatRelative(endingNow.overlap.last_used_at)}.` : "The old value has not been used since the rotation."}</p>
						{(endingNow.used_by ?? []).some((use) => use.accepts_until) && routeLinks((endingNow.used_by ?? []).filter((use) => use.accepts_until))}
					</div>
				</ConfirmDialog>
			)}

			<Modal isOpen={availabilityFor !== null} onOpenChange={(open) => !open && setAvailabilityFor(null)}>
				<Modal.Backdrop>
					<Modal.Container placement='auto' size='md'>
						<Modal.Dialog>
							<Modal.CloseTrigger />
							<Modal.Header>
								<Modal.Heading className='truncate'>{availabilityFor?.bound ? `Change availability of ${availabilityFor.key}` : `Add ${availabilityFor?.key ?? "secret"} to this route`}</Modal.Heading>
							</Modal.Header>
							<Modal.Body>{stageCheckboxes}</Modal.Body>
							<DialogFooter
								submitLabel={availabilityFor?.bound ? "Save" : "Add to route"}
								isDisabled={!availabilityFor?.bound && !stageList.some((stage) => selectedStages[stage])}
								onSubmit={() => {
									if (!availabilityFor) return;
									const versionId = availabilityFor.boundId ?? availabilityFor.version?.id;
									if (versionId)
										bindKey(
											availabilityFor.key,
											versionId,
											stageList.filter((stage) => selectedStages[stage]),
										);
									setAvailabilityFor(null);
								}}
								onCancel={() => setAvailabilityFor(null)}
							/>
						</Modal.Dialog>
					</Modal.Container>
				</Modal.Backdrop>
			</Modal>

			<Modal isOpen={binding !== null} onOpenChange={(open) => !open && setBinding(null)}>
				<Modal.Backdrop>
					<Modal.Container placement='auto' size='md'>
						<Modal.Dialog>
							<Modal.CloseTrigger />
							<Modal.Header>
								<Modal.Heading>Add to this route</Modal.Heading>
							</Modal.Header>
							<Form id='bind-secret-form' onSubmit={bind} validationBehavior='aria'>
								<Modal.Body className='flex flex-col gap-4'>
									<Select variant='secondary' aria-label='Secret version' value={binding?.versionId ?? ""} onChange={(key) => setBinding((previous) => (previous ? { ...previous, versionId: String(key ?? "") } : previous))}>
										<Label>Secret version</Label>
										<Select.Trigger>
											<Select.Value />
											<Select.Indicator />
										</Select.Trigger>
										<Select.Popover>
											<ListBox>
												{versions
													.filter((version) => !version.revoked_at)
													.map((version) => (
														<ListBox.Item key={version.id} id={version.id} textValue={`${version.name} v${version.version}`}>
															{version.name} · v{version.version}
															<ListBox.ItemIndicator />
														</ListBox.Item>
													))}
											</ListBox>
										</Select.Popover>
									</Select>
									<TextField value={binding?.key ?? ""} onChange={(key) => (setBinding((previous) => (previous ? { ...previous, key } : previous)), setBindingError(""))} isInvalid={Boolean(bindingError)}>
										<Label>Name in code</Label>
										<PlainInput variant='secondary' className='font-mono' />
										<p className='text-danger min-h-4 text-xs'>{bindingError}</p>
									</TextField>
									{availability && stageCheckboxes}
								</Modal.Body>
								<DialogFooter submitLabel='Add to route' form='bind-secret-form' isDisabled={!binding?.versionId} onCancel={() => setBinding(null)} />
							</Form>
						</Modal.Dialog>
					</Modal.Container>
				</Modal.Backdrop>
			</Modal>

			{revoking && (
				<ConfirmDialog isOpen onClose={() => setRevoking(null)} title={`Revoke ${revoking.name} v${revoking.version}?`} confirmLabel='Revoke version' isConfirmDisabled={liveUses([revoking]).length > 0} onConfirm={() => revoke(revoking)}>
					{liveUses([revoking]).length > 0 ? (
						<div className='flex flex-col gap-2'>
							<p>These routes run this version now. Switch them to another version and publish first:</p>
							{routeLinks(liveUses([revoking]))}
						</div>
					) : (
						<div className='flex flex-col gap-2'>
							<p>Flows that read this version stop working until they use another one. This can&apos;t be undone.</p>
							{(revoking.used_by ?? []).some((use) => use.draft) && (
								<>
									<p>Drafts that use it:</p>
									{routeLinks((revoking.used_by ?? []).filter((use) => use.draft))}
								</>
							)}
							{(revoking.used_by ?? []).some((use) => use.accepts_until) && (
								<>
									<p>Routes that still accept it after the rotation and stop at once:</p>
									{routeLinks((revoking.used_by ?? []).filter((use) => use.accepts_until))}
								</>
							)}
						</div>
					)}
				</ConfirmDialog>
			)}

			{deletingKey && (
				<ConfirmDialog isOpen onClose={() => setDeletingKey(null)} title={`Delete ${deletingKey}?`} confirmLabel='Delete secret' isConfirmDisabled={liveUses(versionsOf(deletingKey)).length > 0} onConfirm={() => deleteSecret(deletingKey)}>
					{liveUses(versionsOf(deletingKey)).length > 0 ? (
						<div className='flex flex-col gap-2'>
							<p>These routes run a version of it now. Remove it from them and publish first:</p>
							{routeLinks(liveUses(versionsOf(deletingKey)))}
						</div>
					) : (
						<p>
							Revokes every version of {deletingKey} stored in {scopeNames[scopeType]}. Scripts that read it stop working. This can&apos;t be undone.
						</p>
					)}
				</ConfirmDialog>
			)}
		</>
	);
}
