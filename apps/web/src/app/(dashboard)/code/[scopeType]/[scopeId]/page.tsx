"use client";

import { use, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Button, Chip, Description, Dropdown, FieldError, Label, TextField, Tooltip } from "@heroui/react";
import { PlainInput } from "@components/ui/plain-input";
import { IconChevronDown, IconCopy, IconGitFork, IconLock, IconRoute } from "@tabler/icons-react";
import { Page } from "@components/ui/page-header";
import { ErrorState, LoadingState } from "@components/ui/page-state";
import { RowMenu } from "@components/ui/row-menu";
import { EditorFileHeader, EditorPanes, InspectorRow, ReadOnlyNotice } from "@components/code-editor-panes";
import { CodeEditor } from "@components/code-editor";
import { HelperImportPicker } from "@components/helper-import-picker";
import { ScriptingGuide } from "@components/scripting-guide";
import { useUnsavedChanges } from "@components/unsaved-changes";
import { useDashboard } from "@components/shell/dashboard-context";
import { api, ApiFailure } from "@lib/api-client";
import { notify } from "@lib/feedback";
import { formatRelative } from "@lib/format";
import { formatScript, formatScriptForDisplay, scriptDocument } from "@lib/script-document";
import type { Permission } from "@contracts/permissions";
import type { CompilationDiagnostic } from "@contracts/compilation";
import { CodeFileList } from "./code-file-list";
import { MiddlewareSettings, type MiddlewareDraft } from "./middleware-settings";
import { failureChoice, helperFiles, middlewareFiles, sameScope, scopeTypeLabels, type Binding, type CodeFile, type HelperFile, type Module, type Scope } from "./code-files";

type EndpointScope = { name: string; permissions: Permission[]; projectId: string };

type OpenFile = { kind: "helper"; file: HelperFile | null; revision: (Module & { source: string }) | null } | { kind: "middleware"; binding: (Binding & { body: string }) | null };

const helperStarter = (name: string) => `export function ${name.replace(/[^A-Za-z0-9_$]/g, "_") || "example"}(value: string) {\n\treturn value;\n}`;

function middlewareStarter(name = "", stage: Binding["stage"] = "processing") {
	const identifier = name.replace(/[^A-Za-z0-9_$]/g, "_") || "middleware";
	const functionName = /^[A-Za-z_$]/.test(identifier) ? identifier : "middleware_" + identifier;

	return scriptDocument("\treturn ctx.continue();", stage === "ingress" ? "ingress_middleware" : "processing_middleware").replace("function middleware(", "function " + functionName + "(");
}

const emptyDraft: MiddlewareDraft = {
	name: "",
	stage: "processing",
	position: "0",
	failure: "required-retry",
	override: "allowed",
	enabled: true,
};

export default function CodePage({ params }: { params: Promise<{ scopeType: string; scopeId: string }> }) {
	const { scopeType, scopeId } = use(params);

	const { organizations, workspaces, projects } = useDashboard();

	const scopes = [...organizations.filter((scope) => scope.permissions.includes("code.read")).map((scope) => ({ type: "organization" as const, ...scope })), ...workspaces.filter((scope) => scope.permissions.includes("code.read")).map((scope) => ({ type: "workspace" as const, ...scope })), ...projects.filter((scope) => scope.permissions.includes("code.read")).map((scope) => ({ type: "project" as const, ...scope }))];
	const selectedScope = scopes.find((scope) => scope.type === scopeType && scope.id === scopeId);
	const valid = ["organization", "workspace", "project", "endpoint"].includes(scopeType);
	const scope: Scope = { type: valid ? (scopeType as Scope["type"]) : "project", id: scopeId };
	const isRoute = scopeType === "endpoint";

	const [endpointScope, setEndpointScope] = useState<EndpointScope | null>(null);
	const [modules, setModules] = useState<Module[]>([]);
	const [bindings, setBindings] = useState<Binding[]>([]);
	const [loadError, setLoadError] = useState("");
	const [loading, setLoading] = useState(true);
	const [loaded, setLoaded] = useState(false);
	const [busy, setBusy] = useState(false);

	const [open, setOpen] = useState<OpenFile | null>(null);
	const [opening, setOpening] = useState(false);
	const [forking, setForking] = useState(false);
	const [name, setName] = useState("");
	const [body, setBody] = useState("");
	const [draft, setDraft] = useState<MiddlewareDraft>(emptyDraft);
	const [sharedBindings, setSharedBindings] = useState<Record<string, string>>({});
	const [secretBindings, setSecretBindings] = useState<Record<string, string>>({});
	const [baseline, setBaseline] = useState("");
	const [diagnostics, setDiagnostics] = useState<CompilationDiagnostic[]>([]);
	const [nameError, setNameError] = useState("");
	const [savedLabel, setSavedLabel] = useState("");

	const selectedKey = open?.kind === "helper" ? (open.file?.key ?? null) : open?.kind === "middleware" && open.binding ? "middleware:" + open.binding.id : null;
	const snapshot = JSON.stringify({ name, body, draft });
	const dirty = Boolean(open) && Boolean(baseline) && snapshot !== baseline;

	const { dialog: unsavedDialog, confirmDiscard } = useUnsavedChanges(dirty);

	const rights = selectedScope?.permissions ?? endpointScope?.permissions ?? [];
	const canEdit = rights.includes("code.edit");
	const canPublish = rights.includes("code.publish");
	const canWriteMiddleware = canEdit && canPublish;
	const scopeName = selectedScope?.name ?? endpointScope?.name ?? scopeTypeLabels[scope.type];
	const helperScope = isRoute ? (endpointScope ? { type: "project" as const, id: endpointScope.projectId } : undefined) : { type: scope.type as Exclude<Scope["type"], "endpoint">, id: scope.id };

	const helpers = isRoute ? null : helperFiles(modules, scope);
	const ingress = middlewareFiles(bindings, "ingress");
	const processing = middlewareFiles(bindings, "processing");
	const hasLocalFiles = Boolean(helpers?.some((file) => file.local)) || bindings.some((binding) => binding.editable);

	const fetchData = useCallback(async () => {
		const query = "?scopeType=" + scopeType + "&scopeId=" + encodeURIComponent(scopeId);
		const [nextModules, nextBindings, endpoint] = await Promise.all([scopeType === "endpoint" ? Promise.resolve([] as Module[]) : api<Module[]>("/shared-code" + query), api<Binding[]>("/middleware" + query), scopeType === "endpoint" ? api<EndpointScope>("/endpoints/" + scopeId) : Promise.resolve(null)]);

		return { nextModules, nextBindings, endpoint };
	}, [scopeType, scopeId]);

	const receive = useCallback(({ nextModules, nextBindings, endpoint }: Awaited<ReturnType<typeof fetchData>>) => {
		setModules(nextModules);
		setBindings(nextBindings);
		setEndpointScope(endpoint);
		setLoaded(true);
		setLoadError("");
		setLoading(false);
	}, []);

	const load = useCallback(async () => {
		try {
			const data = await fetchData();
			receive(data);

			return data;
		} catch (cause) {
			setLoadError(cause instanceof Error ? cause.message : "");
			setLoading(false);

			return null;
		}
	}, [fetchData, receive]);

	useEffect(() => {
		if (!valid) return;
		let active = true;
		fetchData().then(
			(data) => {
				if (active) receive(data);
			},
			(cause) => {
				if (!active) return;
				setLoadError(cause instanceof Error ? cause.message : "");
				setLoading(false);
			},
		);

		return () => {
			active = false;
		};
	}, [fetchData, receive, valid]);

	function originName(target: Scope) {
		if (sameScope(target, scope)) return scopeName;

		return scopes.find((candidate) => candidate.type === target.type && candidate.id === target.id)?.name ?? scopeTypeLabels[target.type];
	}

	function originHref(target: Scope) {
		return scopes.some((candidate) => candidate.type === target.type && candidate.id === target.id) ? "/code/" + target.type + "/" + target.id : null;
	}

	function failed(title: string, cause: unknown, retry?: () => void) {
		if (cause instanceof ApiFailure) setDiagnostics(cause.diagnostics ?? []);
		notify.failed(title, { description: cause instanceof Error ? cause.message : undefined, retry });
	}

	function reset(
		next: OpenFile,
		values: {
			name: string;
			body: string;
			draft?: MiddlewareDraft;
			shared?: Record<string, string>;
			secrets?: Record<string, string>;
		},
	) {
		const nextDraft = values.draft ?? emptyDraft;
		setOpen(next);
		setForking(false);
		setName(values.name);
		setBody(values.body);
		setDraft(nextDraft);
		setSharedBindings(values.shared ?? {});
		setSecretBindings(values.secrets ?? {});
		setDiagnostics([]);
		setNameError("");
		setSavedLabel("");
		setBaseline(JSON.stringify({ name: values.name, body: values.body, draft: nextDraft }));
	}

	function startHelper() {
		confirmDiscard(() => reset({ kind: "helper", file: null, revision: null }, { name: "", body: helperStarter("") }));
	}

	function startMiddleware(stage: Binding["stage"] = "processing") {
		confirmDiscard(() => reset({ kind: "middleware", binding: null }, { name: "", body: middlewareStarter("", stage), draft: { ...emptyDraft, stage } }));
	}

	async function openHelper(file: HelperFile) {
		setOpening(true);
		try {
			const revision = await api<Module & { source: string }>("/shared-code/" + file.latest.id);
			revision.source = await formatScriptForDisplay(revision.source);
			reset({ kind: "helper", file, revision }, { name: revision.name, body: revision.source });
		} catch (cause) {
			failed("Couldn't open " + file.name, cause, () => void openHelper(file));
		} finally {
			setOpening(false);
		}
	}

	async function openMiddleware(target: Binding) {
		setOpening(true);
		try {
			const full = await api<Binding & { body: string }>("/middleware/" + target.id);
			// The detail response doesn't know which scope is open; the list's flag says whether this scope owns it.
			full.editable = target.editable;
			full.body = await formatScriptForDisplay(scriptDocument(full.body, full.stage === "ingress" ? "ingress_middleware" : "processing_middleware", full.sharedBindings));
			reset(
				{ kind: "middleware", binding: full },
				{
					name: full.name,
					body: full.body,
					draft: {
						name: full.name,
						stage: full.stage,
						position: String(full.position),
						failure: failureChoice(full.failurePolicy, full.requiredAction),
						override: full.overridePolicy,
						enabled: full.enabled,
					},
					shared: full.sharedBindings,
					secrets: full.secretBindings,
				},
			);
		} catch (cause) {
			failed("Couldn't open " + target.name, cause, () => void openMiddleware(target));
		} finally {
			setOpening(false);
		}
	}

	function openFile(file: CodeFile) {
		if (open && selectedKey === file.key) return;
		confirmDiscard(() => void (file.kind === "helper" ? openHelper(file) : openMiddleware(file.binding)));
	}

	function fork() {
		if (!open) return;
		setForking(true);
		if (open.kind === "middleware") setDraft((current) => ({ ...current, enabled: true }));
	}

	async function reorder(items: Binding[]) {
		if (!items.length || busy) return;
		setBusy(true);
		try {
			await api("/middleware/reorder", { method: "POST", json: { scope, stage: items[0].stage, items: items.map((item) => ({ id: item.id, version: item.version })) } });
			const data = await load();
			if (data && open?.kind === "middleware" && open.binding) {
				const updated = data.nextBindings.find((item) => item.id === open.binding!.id);
				if (updated) setOpen({ kind: "middleware", binding: { ...open.binding, version: updated.version, position: updated.position } });
			}
		} catch (cause) {
			failed("Couldn't change the run order", cause);
		} finally {
			setBusy(false);
		}
	}

	function move(offset: number) {
		if (open?.kind !== "middleware" || !open.binding) return;
		const items = bindings.filter((item) => item.editable && item.stage === open.binding!.stage);
		const index = items.findIndex((item) => item.id === open.binding!.id);
		const target = index + offset;
		if (index < 0 || target < 0 || target >= items.length) return;
		[items[index], items[target]] = [items[target], items[index]];
		void reorder(items);
	}

	async function copyHelper(file: HelperFile) {
		setBusy(true);
		try {
			await api("/shared-code/" + file.latest.id + "/copy", { method: "POST", json: { scope, name: file.name } });
			const data = await load();
			const copied = data && helperFiles(data.nextModules, scope).find((candidate) => candidate.local && candidate.name === file.name);
			if (copied) await openHelper(copied);
			notify.done("Copied " + file.name + " to " + scopeName);
		} catch (cause) {
			failed("Couldn't copy " + file.name, cause);
		} finally {
			setBusy(false);
		}
	}

	async function save(source = body) {
		if (!open || busy) return;
		const fileName = open.kind === "helper" ? name.trim() : draft.name.trim();
		if (!fileName) {
			setNameError("Enter a name.");

			return;
		}

		if (open.kind === "helper" && !/^[A-Za-z_$][\w$]*$/.test(fileName)) {
			setNameError("Use letters, numbers, _ or $, starting with a letter.");

			return;
		}

		setBusy(true);
		setNameError("");
		setDiagnostics([]);
		try {
			if (open.kind === "helper") {
				const formatted = await formatScript(source);
				setBody(formatted);
				await api("/shared-code", {
					method: "POST",
					json: {
						scope,
						name: fileName,
						source: formatted,
						...(open.revision ? { originRevisionId: open.revision.id } : {}),
					},
				});
				const data = await load();
				const saved = data && helperFiles(data.nextModules, scope).find((candidate) => candidate.local && candidate.name === fileName);
				if (saved) {
					await openHelper(saved);
					setSavedLabel("Saved as v" + saved.versions);
				}
			} else {
				const formatted = await formatScript(scriptDocument(source, draft.stage === "ingress" ? "ingress_middleware" : "processing_middleware", sharedBindings));
				setBody(formatted);
				const editing = open.binding && open.binding.editable && !forking ? open.binding : null;
				const value = {
					name: fileName,
					body: formatted,
					position: Number(draft.position),
					failurePolicy: draft.failure === "optional" ? "optional" : "required",
					overridePolicy: draft.override,
					requiredAction: draft.failure === "required-fail" ? "fail" : "retry",
					sharedBindings,
					secretBindings,
				};
				const result = await api<{ id?: string } | null>(editing ? "/middleware/" + editing.id : "/middleware", {
					method: editing ? "PATCH" : "POST",
					...(editing ? { version: editing.version } : {}),
					json: editing
						? { ...value, enabled: draft.enabled }
						: {
								...value,
								scope,
								stage: draft.stage,
								...(forking && open.binding ? { originBindingId: open.binding.id } : {}),
							},
				});
				const data = await load();
				const savedId = editing?.id ?? result?.id ?? data?.nextBindings.find((candidate) => candidate.editable && candidate.stage === draft.stage && candidate.name === fileName)?.id;
				const saved = savedId ? data?.nextBindings.find((candidate) => candidate.id === savedId) : undefined;
				if (saved) {
					await openMiddleware(saved);
					setSavedLabel("Saved");
				}
			}
		} catch (cause) {
			failed("Couldn't save " + fileName, cause, () => void save(source));
		} finally {
			setBusy(false);
		}
	}

	if (!valid) notFound();
	if (loading) return <LoadingState label='Loading code…' size='page' />;
	if (!loaded)
		return (
			<ErrorState
				size='page'
				title={isRoute ? "Couldn't load middleware" : "Couldn't load shared code"}
				description={loadError || undefined}
				onRetry={() => {
					setLoading(true);
					void load();
				}}
			/>
		);

	const openHelperFile = open?.kind === "helper" ? open.file : null;
	const openBinding = open?.kind === "middleware" ? open.binding : null;
	const isNew = Boolean(open) && !openHelperFile && !openBinding;
	const inherited = Boolean(open) && !isNew && !(openHelperFile?.local ?? openBinding?.editable);
	const owner = openHelperFile?.scope ?? openBinding?.scope ?? scope;
	const ownerName = originName(owner);
	const ownerHref = inherited ? originHref(owner) : null;
	const canWrite = open?.kind === "helper" ? canEdit : canWriteMiddleware;
	const readOnly = !canWrite || (inherited && !forking);
	const overridesLocked = openBinding?.overridePolicy === "forbidden";
	const canFork = canWrite && inherited && !forking && !overridesLocked && (open?.kind === "helper" || Boolean(ownerHref));
	const stageFiles = openBinding ? (openBinding.stage === "ingress" ? ingress : processing) : [];
	const runOrder = openBinding ? stageFiles.find((file) => file.binding.id === openBinding.id) : undefined;
	const localStage = openBinding ? bindings.filter((item) => item.editable && item.stage === openBinding.stage) : [];
	const fileTitle = open?.kind === "helper" ? name || "New helper" : draft.name || "New middleware";

	const localVersions = helpers?.find((file) => file.local && file.name === name.trim())?.versions ?? 0;
	const saveLabel = open?.kind === "helper" ? "Save as v" + (localVersions + 1) : forking ? "Save copy" : isNew ? "Create middleware" : "Save";

	const versionStatus = openHelperFile ? "v" + openHelperFile.versions + " · " + (inherited ? ownerName + " · " : "") + "saved " + formatRelative(openHelperFile.latest.createdAt) : openBinding ? "v" + openBinding.version + (inherited ? " · " + ownerName : "") : "Not saved yet";

	const newMenu = isRoute
		? canWriteMiddleware && <Button onPress={() => startMiddleware()}>New middleware</Button>
		: (canEdit || canWriteMiddleware) && (
				<Dropdown>
					<Button>
						New
						<IconChevronDown size={16} aria-hidden='true' />
					</Button>
					<Dropdown.Popover placement='bottom end'>
						<Dropdown.Menu aria-label='New file' disabledKeys={[...(canEdit ? [] : ["helper"]), ...(canWriteMiddleware ? [] : ["middleware"])]} onAction={(key) => (key === "helper" ? startHelper() : startMiddleware())}>
							<Dropdown.Item id='helper' textValue='New helper'>
								<Label>New helper</Label>
							</Dropdown.Item>
							<Dropdown.Item id='middleware' textValue='New middleware'>
								<Label>New middleware</Label>
							</Dropdown.Item>
						</Dropdown.Menu>
					</Dropdown.Popover>
				</Dropdown>
			);

	const editorPane = !open ? (
		opening ? (
			<LoadingState label='Opening file…' />
		) : (
			<div className='border-border flex min-w-0 flex-col items-center gap-5 rounded-2xl border border-dashed px-4 py-12 text-center'>
				<div className='flex flex-col gap-1'>
					<h2 className='text-lg font-semibold'>{hasLocalFiles ? "Open a file" : isRoute ? "No middleware for " + scopeName : "No shared code in " + scopeName}</h2>
					<p className='text-muted text-sm'>{hasLocalFiles ? "Choose a file on the left, or create one." : isRoute ? "Middleware here runs for this route only." : "Code here is available to every project and route in " + scopeName + "."}</p>
				</div>
				<div className='grid w-full max-w-lg gap-3 sm:grid-cols-2'>
					{!isRoute && (
						<Button variant='secondary' className='h-auto flex-col items-start gap-1 p-4 text-left' isDisabled={!canEdit} onPress={startHelper}>
							<span className='font-semibold'>New helper</span>
							<span className='text-muted text-sm font-normal'>Functions your code can import</span>
						</Button>
					)}
					<Button variant='secondary' className={`h-auto flex-col items-start gap-1 p-4 text-left ${isRoute ? "sm:col-span-2" : ""}`} isDisabled={!canWriteMiddleware} onPress={() => startMiddleware()}>
						<span className='font-semibold'>New middleware</span>
						<span className='text-muted text-sm font-normal'>{isRoute ? "Runs before this route's scripts" : "Runs for every route, in order"}</span>
					</Button>
				</div>
			</div>
		)
	) : (
		<>
			<EditorFileHeader
				name={fileTitle}
				backLabel='Files'
				onBack={() => confirmDiscard(() => setOpen(null))}
				chips={
					dirty ? (
						<Chip size='sm' variant='soft' color='warning'>
							Unsaved changes
						</Chip>
					) : readOnly ? (
						<Chip size='sm' variant='soft'>
							<IconLock size={12} aria-hidden='true' />
							Read-only
						</Chip>
					) : forking ? (
						<Chip size='sm' variant='soft' color='accent'>
							Fork
						</Chip>
					) : savedLabel ? (
						<Chip size='sm' variant='soft' color='success'>
							{savedLabel}
						</Chip>
					) : isNew ? (
						<Chip size='sm' variant='soft'>
							New
						</Chip>
					) : null
				}
				actions={
					<>
						{open.kind === "helper" && openHelperFile && canEdit && (
							<RowMenu
								label={"Actions for " + openHelperFile.name}
								items={[
									{
										id: "copy",
										label: "Copy to " + scopeName,
										icon: <IconCopy />,
										isDisabled: busy,
										onAction: () => void copyHelper(openHelperFile),
									},
								]}
							/>
						)}
						{open.kind === "middleware" && !readOnly && helperScope && (
							<HelperImportPicker
								scope={helperScope}
								body={body}
								disabled={busy}
								onImport={(next, helperName, id) => {
									setBody(next);
									setSharedBindings((previous) => ({ ...previous, [helperName]: id }));
								}}
							/>
						)}
						{inherited && !forking && canWrite && (
							<Tooltip isDisabled={canFork}>
								<Tooltip.Trigger className='inline-flex' tabIndex={canFork ? undefined : 0}>
									<Button isDisabled={!canFork || busy} onPress={fork}>
										<IconGitFork size={16} aria-hidden='true' />
										Fork to edit
									</Button>
								</Tooltip.Trigger>
								<Tooltip.Content>{overridesLocked ? ownerName + " doesn't allow overrides" : "You need access to " + ownerName + " to fork this"}</Tooltip.Content>
							</Tooltip>
						)}
						{!readOnly && (
							<Button isPending={busy} isDisabled={busy} onPress={() => void save()}>
								{saveLabel}
							</Button>
						)}
					</>
				}
			/>
			{inherited && (
				<ReadOnlyNotice
					action={
						ownerHref && (
							<Link href={ownerHref} className='link text-sm'>
								Open in {ownerName}
							</Link>
						)
					}
				>
					{forking ? "Saving creates a copy in " + scopeName + " that replaces it here." : canFork ? "Inherited from " + ownerName + ". A fork is a copy in " + scopeName + " that replaces it for " + scopeName + "'s routes." : "Inherited from " + ownerName + "."}
				</ReadOnlyNotice>
			)}
			<CodeEditor
				key={selectedKey ?? "new-" + open.kind}
				label={open.kind === "helper" ? "Shared helper code" : "Middleware code"}
				value={body}
				diagnostics={diagnostics}
				bindings={open.kind === "middleware" ? sharedBindings : undefined}
				helperScope={open.kind === "middleware" ? helperScope : undefined}
				onSave={!readOnly && !busy ? (source) => void save(source) : undefined}
				onChange={(next) => {
					setBody(next);
					setSavedLabel("");
				}}
				readOnly={busy || readOnly}
				heightClassName='h-[min(32rem,60dvh)]'
				status={versionStatus}
			/>
		</>
	);

	const inspector = open && (
		<>
			<h3 className='font-semibold'>Settings</h3>
			{open.kind === "helper" ? (
				<div className='flex flex-col gap-4'>
					{readOnly || (openHelperFile?.local && !forking) ? (
						<dl className='flex flex-col gap-2'>
							<InspectorRow label='Name'>
								<span className='font-mono'>{name}</span>
							</InspectorRow>
							<InspectorRow label='Defined in'>{ownerName}</InspectorRow>
							{openHelperFile && <InspectorRow label='Versions'>{openHelperFile.versions}</InspectorRow>}
							{openHelperFile && <InspectorRow label='Last saved'>{formatRelative(openHelperFile.latest.createdAt)}</InspectorRow>}
						</dl>
					) : (
						<TextField
							value={name}
							onChange={(next) => {
								setBody((current) => (current === helperStarter(name) && /^[A-Za-z_$]/.test(next || "e") ? helperStarter(next) : current));
								setName(next);
								setNameError("");
							}}
							maxLength={100}
							isInvalid={Boolean(nameError)}
							isDisabled={busy}
						>
							<Label>Helper name</Label>
							<PlainInput variant='secondary' className='font-mono' />
							<Description>Code imports it as @shared/{name || "name"}.</Description>
							<FieldError>{nameError}</FieldError>
						</TextField>
					)}
					{!isRoute && !readOnly && <p className='text-muted text-sm'>Each save adds a version. Flows keep the version they were published with.</p>}
				</div>
			) : (
				<>
					<MiddlewareSettings
						draft={draft}
						onChange={(next) => {
							setDraft((current) => {
								const merged = { ...current, ...next };
								if (isNew && (next.name !== undefined || next.stage !== undefined)) setBody((text) => (text === middlewareStarter(current.name, current.stage) ? middlewareStarter(merged.name, merged.stage) : text));

								return merged;
							});
							if (next.name !== undefined) setNameError("");
							setSavedLabel("");
						}}
						binding={openBinding}
						readOnly={readOnly}
						isNew={isNew || forking}
						stageLocked={forking}
						nameError={nameError}
						localOrder={openBinding?.editable && !forking ? { index: localStage.findIndex((item) => item.id === openBinding.id), count: localStage.length } : null}
						runOrder={runOrder ? { order: runOrder.order, count: stageFiles.length } : null}
						scopeName={scopeName}
						ownerName={ownerName}
						busy={busy}
						onMove={move}
					/>
					{!readOnly && <p className='text-muted border-border border-t pt-3 text-sm'>Routes pick up changes when they&apos;re next published.</p>}
				</>
			)}
		</>
	);

	return (
		<Page title={isRoute ? "Middleware" : "Shared code"} description={isRoute ? "Code that runs for every event " + scopeName + " receives." : "Helpers your scripts import and middleware that runs for every route."} actions={newMenu}>
			{unsavedDialog}
			<EditorPanes
				listLabel='Files'
				fileOpen={Boolean(open) || opening}
				list={
					<CodeFileList
						helpers={helpers}
						ingress={ingress}
						processing={processing}
						scopeName={scopeName}
						selectedKey={selectedKey}
						dirty={dirty}
						originOf={(file) => originName(file.scope)}
						onOpen={openFile}
						canReorder={canWriteMiddleware && !busy}
						onReorder={(items) => void reorder(items)}
						onNewHelper={!isRoute && canEdit ? startHelper : undefined}
						onNewMiddleware={canWriteMiddleware ? startMiddleware : undefined}
						footer={
							<div className='border-border mt-1 flex flex-col items-start gap-1 border-t pt-2'>
								{isRoute && endpointScope && (
									<Link href={"/code/project/" + endpointScope.projectId} className='link inline-flex items-center gap-1 px-2 text-sm'>
										<IconRoute size={14} aria-hidden='true' />
										Open shared code
									</Link>
								)}
								<ScriptingGuide />
							</div>
						}
					/>
				}
				editor={editorPane}
				inspector={open ? inspector : undefined}
			/>
		</Page>
	);
}
