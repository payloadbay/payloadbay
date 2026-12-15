"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Button, Chip, Tabs, Tooltip } from "@heroui/react";
import { IconDeviceFloppy, IconHistory, IconRocket } from "@tabler/icons-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { flowLaneNames, flowNodeCatalog, nodeTitle, parseFlow, type FlowDefinition, type FlowLane, type FlowNodeType } from "@contracts/flow";
import { compileFlow } from "@sdk/flow/compiler";
import { CodeEditor } from "@components/code-editor";
import { FlowCanvas } from "@components/flow/flow-canvas";
import { FlowCodeView } from "@components/flow/flow-code-view";
import { FlowInspector } from "@components/flow/flow-inspector";
import { addNode, attributeDiagnostics, newNode, newNodeId, nodeById, problemsByNode, removeNodes, secretsOfFlow, updateNode, wouldReplaceLane, type FlowTraceStep } from "@components/flow/flow-model";
import { StepPalette } from "@components/flow/flow-palette";
import { HelperImportPicker } from "@components/helper-import-picker";
import { ScriptingGuide } from "@components/scripting-guide";
import { ConfirmDialog } from "@components/ui/confirm-dialog";
import { Page } from "@components/ui/page-header";
import { ProblemAlert } from "@components/ui/problem-alert";
import { api } from "@lib/api-client";
import { pluralize } from "@lib/format";
import { RestrictedSection } from "./restricted-section";
import { scriptsOffDocs, scriptsOffMessage } from "./route-publications";
import type { RouteWorkspace } from "./route-types";

type RouteFlowProps = {
	workspace: RouteWorkspace;
	/** The path the last test run took, so the canvas can show it. */
	trace?: FlowTraceStep[];
};

/** The route's flow: canvas, step settings and the code behind it. Replaces the former Scripts page. */
export function RouteFlow({ workspace, trace }: RouteFlowProps) {
	const { route, drafts, flow, projectId, busy, can, changes, history, scriptsEnabled } = workspace;

	const router = useRouter();
	const search = useSearchParams();

	const requestedStep = search.get("step");
	const requestedAdd = search.get("add");

	// Starts on the step a link arrived with, or on the step `?add=` is about to create (its id is known before it exists).
	const [selectedId, setSelectedId] = useState<string | null>(() => requestedStep ?? (requestedAdd === "verify" && flow ? newNodeId(flow.definition, "verify") : null));
	const [view, setView] = useState<"canvas" | "code">("canvas");
	const [replacing, setReplacing] = useState<{ type: FlowNodeType; lane: FlowLane; position?: { x: number; y: number } } | null>(null);
	const [removing, setRemoving] = useState<string | null>(null);
	const [targetNames, setTargetNames] = useState<string[]>([]);

	const editable = can("code.edit") && Boolean(flow);
	const definition = flow?.definition;

	const parsed = useMemo(() => (definition ? parseFlow(definition) : null), [definition]);

	const problems = useMemo(() => parsed?.problems ?? [], [parsed]);

	const compiled = useMemo(() => (parsed?.flow && !parsed.problems.length ? compileFlow(parsed.flow, { allowNative: Boolean(route.forwardGroupId) }) : null), [parsed, route.forwardGroupId]);

	const byNode = useMemo(() => problemsByNode(problems), [problems]);

	const attributed = useMemo(() => attributeDiagnostics(compiled ?? flow?.state.compiled ?? null, workspace.diagnostics), [compiled, flow?.state.compiled, workspace.diagnostics]);

	const selected = definition ? nodeById(definition, selectedId) : undefined;

	// Links from Script test and Versions arrive with the step to show; Request protection asks for a Verify step.
	useEffect(() => {
		if (!requestedStep && !requestedAdd) return;
		if (requestedAdd === "verify" && flow && can("code.edit")) flow.setDefinition(addNode(flow.definition, "verify", "ingress", { after: flow.definition.nodes.find((node) => node.lane === "ingress" && node.type === "webhook")?.id }).flow);

		router.replace("?section=flow");
		// Only on arrival: the flow and permissions are loaded with the page.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [requestedStep, requestedAdd, router]);

	// Target names of the destination, so a Deliver step can pick them by name.
	useEffect(() => {
		if (!route.forwardGroupId) return;
		let active = true;
		api<{ id: string; targets: { name: string }[] }[]>("/projects/" + projectId + "/target-groups").then(
			(groups) => active && setTargetNames(groups.find((group) => group.id === route.forwardGroupId)?.targets.map((target) => target.name) ?? []),
			() => undefined,
		);

		return () => {
			active = false;
		};
	}, [projectId, route.forwardGroupId]);

	const change = useCallback((update: (previous: FlowDefinition) => FlowDefinition) => flow?.setDefinition(update), [flow]);

	const description = route.forwardGroupId ? `What happens to each request while the sender waits, and to each accepted event before it's delivered to ${route.forwardGroupName ?? "its destination"}.` : "What happens to each request this route receives.";

	if (!drafts || !flow || !definition)
		return (
			<Page title='Flow' description={description}>
				<RestrictedSection title="You can't read this route's flow" permission='Read code' scopeName={workspace.projectName} />
			</Page>
		);

	function place(type: FlowNodeType, lane: FlowLane, position?: { x: number; y: number }) {
		change((previous) => {
			if (position) {
				let next = previous;
				if (type === "script")
					next = removeNodes(
						next,
						next.nodes.filter((node) => node.lane === lane && !flowNodeCatalog[node.type].start).map((node) => node.id),
					);
				const id = newNodeId(next, type);
				setSelectedId(id);

				return { ...next, nodes: [...next.nodes, newNode(type, lane, id, position)] };
			}

			const anchor = selected && selected.lane === lane ? selected.id : undefined;
			const result = addNode(previous, type, lane, { after: anchor });
			setSelectedId(result.id);

			return result.flow;
		});
	}

	function add(type: FlowNodeType, lane: FlowLane, position?: { x: number; y: number }) {
		if (wouldReplaceLane(definition!, type, lane)) setReplacing({ type, lane, position });
		else place(type, lane, position);
	}

	function remove(id: string) {
		change((previous) => removeNodes(previous, [id]));
		if (selectedId === id) setSelectedId(null);
	}

	const unsaved = flow.dirty;
	const currentVersion = history.find((publication) => publication.id === route.activePublicationId);
	const pending = unsaved || !route.activePublicationId || (changes?.count ?? 0) > 0;
	const problemCount = problems.length + workspace.diagnostics.length;
	const needsRuntime = compiled ? !(compiled.ingress.native && compiled.processing.native) : true;
	const bound = new Set([...Object.keys(drafts.ingress.secret_bindings), ...Object.keys(drafts.processing.secret_bindings)]);
	const unsetSecrets = [
		...new Map(
			secretsOfFlow(definition)
				.filter((item) => !bound.has(item.name))
				.map((item) => [item.name, item]),
		).values(),
	];
	const codeNode = selected && (selected.type === "code" || selected.type === "script") ? selected : undefined;
	const codeDiagnostics = codeNode ? attributed.filter((item) => item.nodeId === codeNode.id).map((item) => ({ ...item.diagnostic, line: item.line })) : [];

	return (
		<Page
			title='Flow'
			description={description}
			meta={
				<>
					{unsaved ? (
						<Chip size='sm' variant='soft' color='warning'>
							Unsaved changes
						</Chip>
					) : problemCount > 0 ? (
						<Chip size='sm' variant='soft' color='warning'>
							Draft saved · {pluralize(problemCount, "problem")}
						</Chip>
					) : (
						<span className='text-muted text-sm'>Draft saved</span>
					)}
					{/* Which version is live, and whether the draft is something else, so a rollback is never invisible here. */}
					{!route.activePublicationId ? <span className='text-muted text-sm'>Not published</span> : changes && changes.count > 0 ? <span className='text-muted text-sm'>{pluralize(changes.count, "change")} not published</span> : <span className='text-muted text-sm'>{currentVersion ? `v${currentVersion.version_number} is current` : "Published"}</span>}
				</>
			}
			actions={
				editable && (
					<>
						<Button variant='secondary' isPending={busy} isDisabled={busy} onPress={() => void flow.save()}>
							<IconDeviceFloppy size={18} aria-hidden='true' />
							Save flow
						</Button>
						{can("code.publish") &&
							(pending && problemCount === 0 ? (
								<Link href='?section=versions' className='button button--primary'>
									<IconRocket size={18} aria-hidden='true' />
									Review and publish
								</Link>
							) : pending ? (
								<Tooltip delay={0}>
									<Link href='?section=versions' className='button button--secondary'>
										<IconRocket size={18} aria-hidden='true' />
										Review and publish
									</Link>
									<Tooltip.Content>Fix {pluralize(problemCount, "problem")} first</Tooltip.Content>
								</Tooltip>
							) : (
								<Link href='?section=versions' className='button button--secondary'>
									<IconHistory size={18} aria-hidden='true' />
									Versions
								</Link>
							))}
					</>
				)
			}
		>
			{!scriptsEnabled && needsRuntime && <ProblemAlert status='warning' title={scriptsOffMessage} cause='Steps beyond the built-in Respond and Deliver need the script runtime. You can still design and save the flow.' action={{ label: "How to turn scripts on", href: scriptsOffDocs }} />}
			{flow.state.converted && definition.nodes.some((node) => node.type === "script") && <ProblemAlert status='accent' title='This route was written as scripts' cause='Each script is a Script file step here and keeps working as before. Replace a step with built-in steps whenever you like.' />}

			{problems.length > 0 && (
				<section aria-label='Flow problems' className='border-danger/40 bg-danger/5 flex min-w-0 flex-col gap-2 rounded-2xl border p-4'>
					<h2 className='text-danger text-sm font-medium'>{pluralize(problems.length, "problem")} to fix before publishing</h2>
					<ul className='flex min-w-0 flex-col gap-1 text-sm'>
						{problems.slice(0, 8).map((problem, index) => {
							const node = nodeById(definition, problem.nodeId);

							return (
								<li key={index} className='flex min-w-0 flex-wrap items-baseline gap-x-2'>
									{node && (
										<Button size='sm' variant='tertiary' className='h-6 px-2 text-xs' onPress={() => setSelectedId(node.id)}>
											{nodeTitle(node)}
										</Button>
									)}
									<span className='min-w-0 break-words'>{problem.message}</span>
								</li>
							);
						})}
						{problems.length > 8 && <li className='text-muted'>and {pluralize(problems.length - 8, "more problem")}</li>}
					</ul>
				</section>
			)}
			{problems.length === 0 && workspace.diagnostics.length > 0 && (
				<section aria-label='Compile problems' className='border-danger/40 bg-danger/5 flex min-w-0 flex-col gap-2 rounded-2xl border p-4'>
					<h2 className='text-danger text-sm font-medium'>{pluralize(workspace.diagnostics.length, "compile problem")}</h2>
					<ul className='flex min-w-0 flex-col gap-1 text-sm'>
						{attributed.slice(0, 8).map((item, index) => {
							const node = nodeById(definition, item.nodeId);

							return (
								<li key={index} className='flex min-w-0 flex-wrap items-baseline gap-x-2'>
									{node && (
										<Button size='sm' variant='tertiary' className='h-6 px-2 text-xs' onPress={() => setSelectedId(node.id)}>
											{nodeTitle(node)}
										</Button>
									)}
									<span className='min-w-0 break-words'>
										Line {item.line}: {item.diagnostic.message}
									</span>
								</li>
							);
						})}
					</ul>
				</section>
			)}
			{unsetSecrets.length > 0 && (
				<p className='text-warning min-w-0 text-sm'>
					This flow reads {unsetSecrets.map((item) => item.name).join(", ")}, which {unsetSecrets.length === 1 ? "isn't" : "aren't"} set for this route yet. It refuses every request until {unsetSecrets.length === 1 ? "it is" : "they are"}.{" "}
					{can("secrets.manage") && (
						<Link href={`?section=secrets&new=${encodeURIComponent(unsetSecrets[0].name)}`} className='link'>
							Add {unsetSecrets[0].name}
						</Link>
					)}
				</p>
			)}

			<Tabs className='min-w-0 w-full' selectedKey={view} onSelectionChange={(key) => setView(key as "canvas" | "code")}>
				<Tabs.ListContainer>
					<Tabs.List aria-label='Flow views'>
						<Tabs.Tab id='canvas'>
							Canvas
							<Tabs.Indicator />
						</Tabs.Tab>
						<Tabs.Tab id='code'>
							Generated code
							<Tabs.Indicator />
						</Tabs.Tab>
					</Tabs.List>
				</Tabs.ListContainer>
				<Tabs.Panel id='canvas' className='flex min-w-0 flex-col gap-4 pt-4'>
					{editable && <StepPalette onAdd={(type, lane) => add(type, lane)} disabled={busy} lane={selected?.lane ?? null} />}
					<div className='grid min-w-0 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]'>
						<FlowCanvas flow={definition} problems={problems} selectedId={selectedId} onSelect={setSelectedId} onChange={change} onDropStep={editable ? (type, lane, position) => add(type, lane, position) : undefined} trace={trace} editable={editable && !busy} destination={route.forwardGroupName} className='h-[min(36rem,65dvh)] min-h-80' />
						<aside className='border-border bg-surface flex min-w-0 flex-col gap-4 rounded-2xl border p-4' aria-label='Step settings'>
							{selected ? (
								<FlowInspector
									flow={definition}
									node={selected}
									problems={byNode.get(selected.id) ?? []}
									diagnostics={selected.type === "code" || selected.type === "script" ? [] : attributed.filter((item) => item.nodeId === selected.id)}
									editable={editable && !busy}
									boundSecrets={[...bound]}
									canManageSecrets={can("secrets.manage")}
									targetNames={targetNames}
									destination={route.forwardGroupName}
									onChange={(update) => change((previous) => updateNode(previous, selected.id, update))}
									onRemove={() => setRemoving(selected.id)}
								/>
							) : (
								<div className='text-muted flex min-w-0 flex-col gap-3 text-sm'>
									<p className='text-foreground font-medium'>Select a step to change it</p>
									<p>
										<strong className='text-foreground font-medium'>{flowLaneNames.ingress}:</strong> the request is checked and answered. It ends with Respond, which decides whether an event is stored.
									</p>
									<p>
										<strong className='text-foreground font-medium'>{flowLaneNames.processing}:</strong> the stored event is shaped and handed to delivery, dropped or retried later.
									</p>
									{editable && <p>Add steps from the list above or drag them onto the canvas, then connect the outlets. Backspace removes a selected step or connection.</p>}
								</div>
							)}
						</aside>
					</div>
					{codeNode && (
						<section aria-label={`Code of ${nodeTitle(codeNode)}`} className='flex min-w-0 flex-col gap-3'>
							<div className='flex min-w-0 flex-wrap items-end justify-between gap-3'>
								<p className='text-muted min-w-0 flex-[1_1_16rem] text-sm'>
									{codeNode.type === "code" ? (
										<>
											The body of a function with the lane&apos;s middleware contract: <code className='font-mono text-xs'>ctx.continue()</code> follows the Next outlet, any other decision ends the lane here. Secrets are read as <code className='font-mono text-xs'>ctx.secrets.NAME</code>.
										</>
									) : codeNode.lane === "ingress" ? (
										<>
											Exports one handler per method, such as <code className='font-mono text-xs'>export async function POST(ctx: IngressContext)</code>. Other methods get 405.
										</>
									) : (
										<>
											Exports <code className='font-mono text-xs'>processEvent</code> as default; return <code className='font-mono text-xs'>ctx.complete()</code> to deliver the event.
										</>
									)}
								</p>
								<div className='flex min-w-0 flex-wrap items-end gap-2'>
									<HelperImportPicker scope={{ type: "project", id: projectId }} body={codeNode.body} disabled={!editable || busy} onImport={(body) => change((previous) => updateNode(previous, codeNode.id, (node) => ({ ...node, body })))} />
									<ScriptingGuide />
								</div>
							</div>
							<CodeEditor
								key={codeNode.id}
								label={codeNode.type === "script" ? (codeNode.lane === "ingress" ? "Ingress code" : "Processing code") : `${nodeTitle(codeNode)} code`}
								value={codeNode.body}
								stage={codeNode.type === "script" ? codeNode.lane : codeNode.lane === "ingress" ? "ingress_middleware" : "processing_middleware"}
								helperScope={{ type: "project", id: projectId }}
								bindings={drafts[codeNode.lane].shared_bindings}
								diagnostics={codeDiagnostics}
								onSave={editable && !busy ? () => void flow.save() : undefined}
								onChange={(body) => change((previous) => updateNode(previous, codeNode.id, (node) => ({ ...node, body })))}
								readOnly={!editable || busy}
								heightClassName='h-[min(32rem,60dvh)]'
								status={unsaved ? "Not saved yet" : "Saved"}
							/>
						</section>
					)}
				</Tabs.Panel>
				<Tabs.Panel id='code' className='flex min-w-0 flex-col gap-3 pt-4'>
					<FlowCodeView
						flow={definition}
						compiled={compiled}
						diagnostics={workspace.diagnostics}
						projectId={projectId}
						bindings={{ ingress: drafts.ingress.shared_bindings, processing: drafts.processing.shared_bindings }}
						onSelectStep={(id) => {
							setSelectedId(id);
							setView("canvas");
						}}
					/>
				</Tabs.Panel>
			</Tabs>

			{replacing && (
				<ConfirmDialog isOpen onClose={() => setReplacing(null)} status='warning' title={`Replace the steps ${flowLaneNames[replacing.lane].toLowerCase()} with one script file?`} confirmLabel='Replace steps' onConfirm={() => place(replacing.type, replacing.lane, replacing.position)}>
					A script file handles the whole lane, so its other steps are removed. Nothing is saved until you save the flow.
				</ConfirmDialog>
			)}
			{removing && (
				<ConfirmDialog isOpen onClose={() => setRemoving(null)} title={`Remove ${nodeTitle(nodeById(definition, removing) ?? { type: "code" })}?`} confirmLabel='Remove step' onConfirm={() => remove(removing)}>
					Its connections go with it. Nothing is saved until you save the flow.
				</ConfirmDialog>
			)}
		</Page>
	);
}
