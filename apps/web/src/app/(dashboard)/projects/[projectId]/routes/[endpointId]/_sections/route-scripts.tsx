"use client";

import { useEffect, useState } from "react";
import { Button, Card, Chip, Label, ListBox, Select, Tabs } from "@heroui/react";
import { IconDeviceFloppy, IconLock, IconRocket } from "@tabler/icons-react";
import Link from "next/link";
import { CodeEditor } from "@components/code-editor";
import { HelperImportPicker } from "@components/helper-import-picker";
import { ScriptingGuide } from "@components/scripting-guide";
import { ListSkeleton } from "@components/ui/page-state";
import { Page } from "@components/ui/page-header";
import { api } from "@lib/api-client";
import { notify } from "@lib/feedback";
import { formatScript, scriptDocument } from "@lib/script-document";
import { pluralize } from "@lib/format";
import { hmacHttpTemplate } from "@sdk/templates/hmac";
import { unverifiedHttpTemplate } from "@sdk/templates/unverified";
import { stripeTemplate } from "@sdk/templates/stripe";
import { twitchTemplate } from "@sdk/templates/twitch";
import { deliveryTemplate } from "@sdk/templates/delivery";
import { RestrictedSection } from "./restricted-section";
import { stageNames, stages, type RouteWorkspace, type Stage } from "./route-types";

type Middleware = {
	id: string;
	name: string;
	scope: { type: "instance" | "organization" | "workspace" | "project" | "endpoint"; id: string };
	stage: Stage;
	position: number;
	failurePolicy: "required" | "optional";
	requiredAction: "retry" | "fail";
	enabled: boolean;
};

const levels = [
	{ type: "instance", label: "Instance" },
	{ type: "organization", label: "Organization" },
	{ type: "workspace", label: "Workspace" },
	{ type: "project", label: "Project" },
	{ type: "endpoint", label: "This route" },
] as const;

const stageDescriptions: Record<Stage, string> = {
	ingress: "Checks each request and decides the HTTP response.",
	processing: "Runs for each accepted event and decides what is delivered.",
};

type ScriptsTab = Stage | "middleware";

export function RouteScripts({ workspace, initialTab = "ingress" }: { workspace: RouteWorkspace; initialTab?: ScriptsTab }) {
	const { route, drafts, savedDrafts, projectId, endpointId, busy, can, changes } = workspace;

	const [tab, setTab] = useState<ScriptsTab>(initialTab);
	const [templates, setTemplates] = useState<Partial<Record<Stage, string>>>({});

	const editable = can("code.edit");
	const groupName = route.forwardGroupName ?? "its target group";
	const description = route.forwardGroupId ? `Optional scripts that check each request and prepare each event before it's delivered to ${groupName}.` : "Code that runs for every event this route receives.";
	const shown = stages;

	if (!drafts || !savedDrafts)
		return (
			<Page title='Scripts' description={description}>
				<RestrictedSection title="You can't read this route's code" permission='Read code' scopeName={workspace.projectName} />
			</Page>
		);

	async function applyTemplate(stage: Stage, selected: string) {
		setTemplates((previous) => ({ ...previous, [stage]: selected }));
		const source = selected === "hmac" ? hmacHttpTemplate.source : selected === "unverified" ? unverifiedHttpTemplate.source : selected === "stripe" ? stripeTemplate.source : selected === "twitch" ? twitchTemplate.source : selected === "delivery" ? scriptDocument(deliveryTemplate.body, "processing") : null;
		if (source === null) return;

		try {
			const body = await formatScript(source, stage === "ingress" ? undefined : stage);
			workspace.setDrafts((previous) => ({ ...previous, [stage]: { ...previous[stage], body } }));
		} catch (cause) {
			notify.failed("Couldn't load the template", { description: cause instanceof Error ? cause.message : undefined });
		}
	}

	const unsaved = shown.some((stage) => JSON.stringify(drafts[stage]) !== JSON.stringify(savedDrafts[stage]));

	return (
		<Page
			title='Scripts'
			description={description}
			meta={
				<>
					{unsaved ? (
						<Chip size='sm' variant='soft' color='warning'>
							Unsaved changes
						</Chip>
					) : (
						<span className='text-muted text-sm'>Draft saved</span>
					)}
					{!route.activePublicationId ? <span className='text-muted text-sm'>Not published</span> : changes && changes.count > 0 ? <span className='text-muted text-sm'>{pluralize(changes.count, "change")} not published</span> : null}
				</>
			}
			actions={
				editable && (
					<>
						<Button variant='secondary' isPending={busy} isDisabled={busy} onPress={() => void workspace.save(true)}>
							<IconDeviceFloppy size={18} aria-hidden='true' />
							Save draft
						</Button>
						{can("code.publish") && (
							<Link href='?section=history' className='button button--primary'>
								<IconRocket size={18} aria-hidden='true' />
								Review and publish
							</Link>
						)}
					</>
				)
			}
		>
			<Tabs className='min-w-0 w-full' selectedKey={tab} onSelectionChange={(key) => setTab(key as ScriptsTab)}>
				<Tabs.ListContainer>
					<Tabs.List aria-label='Lifecycle scripts'>
						{shown.map((stage) => (
							<Tabs.Tab key={stage} id={stage}>
								{stageNames[stage]}
								{JSON.stringify(drafts[stage]) !== JSON.stringify(savedDrafts[stage]) && <span aria-label='Unsaved changes' className='bg-warning ml-1.5 size-1.5 rounded-full' />}
								<Tabs.Indicator />
							</Tabs.Tab>
						))}
						<Tabs.Tab id='middleware'>
							Middleware
							<Tabs.Indicator />
						</Tabs.Tab>
					</Tabs.List>
				</Tabs.ListContainer>
				{shown.map((stage) => (
					<Tabs.Panel key={stage} id={stage} className='flex min-w-0 flex-col gap-3 pt-4'>
						<div className='flex min-w-0 flex-wrap items-end justify-between gap-3'>
							<p className='text-muted min-w-0 flex-[1_1_16rem] text-sm'>
								{route.forwardGroupId && stage === "ingress" ? (
									<>
										Leave it empty to accept every request and deliver it to {groupName}. Call <code className='font-mono text-xs'>ctx.setTarget(&quot;name&quot;)</code> to choose the target yourself.
									</>
								) : route.forwardGroupId ? (
									<>
										Leave it empty to deliver each event unchanged. Return <code className='font-mono text-xs'>ctx.complete()</code> to deliver it to {groupName}, optionally with a new body, or call <code className='font-mono text-xs'>ctx.setTarget(&quot;name&quot;)</code> first.
									</>
								) : (
									stageDescriptions[stage]
								)}
							</p>
							<div className='flex min-w-0 flex-wrap items-end gap-2'>
								{/* The processing templates send to destinations, which a target group route doesn't use. */}
								{editable && !(route.forwardGroupId && stage === "processing") && (
									<Select className='w-full min-w-0 sm:w-56' variant='secondary' aria-label={stage === "ingress" ? "Ingress template" : "Processing template"} value={templates[stage] ?? ""} onChange={(key) => void applyTemplate(stage, String(key ?? ""))}>
										<Label>Start from a template</Label>
										<Select.Trigger>
											<Select.Value />
											<Select.Indicator />
										</Select.Trigger>
										<Select.Popover>
											<ListBox>
												<ListBox.Item id=''>
													Choose a template
													<ListBox.ItemIndicator />
												</ListBox.Item>
												{stage === "ingress" ? (
													<>
														<ListBox.Item id='hmac'>
															Generic HMAC SHA-256
															<ListBox.ItemIndicator />
														</ListBox.Item>
														<ListBox.Item id='unverified'>
															Explicitly unverified
															<ListBox.ItemIndicator />
														</ListBox.Item>
														<ListBox.Item id='stripe'>
															Stripe
															<ListBox.ItemIndicator />
														</ListBox.Item>
														<ListBox.Item id='twitch'>
															Twitch EventSub
															<ListBox.ItemIndicator />
														</ListBox.Item>
													</>
												) : (
													<ListBox.Item id='delivery'>
														Deliver to default destination
														<ListBox.ItemIndicator />
													</ListBox.Item>
												)}
											</ListBox>
										</Select.Popover>
									</Select>
								)}
								<HelperImportPicker scope={{ type: "project", id: projectId }} body={drafts[stage].body} disabled={!editable || busy} onImport={(body, name, id) => workspace.setDrafts((previous) => ({ ...previous, [stage]: { ...previous[stage], body, shared_bindings: { ...previous[stage].shared_bindings, [name]: id } } }))} />
								<ScriptingGuide />
							</div>
						</div>
						<CodeEditor label={stage === "ingress" ? "Ingress code" : "Processing code"} value={drafts[stage].body} helperScope={{ type: "project", id: projectId }} bindings={drafts[stage].shared_bindings} diagnostics={workspace.diagnostics} onSave={editable && !busy ? () => void workspace.save(false, stage) : undefined} onChange={(body) => workspace.setDrafts((previous) => ({ ...previous, [stage]: { ...previous[stage], body } }))} readOnly={!editable || busy} />
					</Tabs.Panel>
				))}
				<Tabs.Panel id='middleware' className='min-w-0 pt-4'>
					<MiddlewarePipeline endpointId={endpointId} projectId={projectId} />
				</Tabs.Panel>
			</Tabs>
		</Page>
	);
}

/** What runs around this route's scripts, level by level, in run order. */
function MiddlewarePipeline({ endpointId, projectId }: { endpointId: string; projectId: string }) {
	const [items, setItems] = useState<Middleware[] | null>(null);
	const [failed, setFailed] = useState(false);
	const [retry, setRetry] = useState(0);

	useEffect(() => {
		let active = true;

		api<Middleware[]>("/middleware?scopeType=endpoint&scopeId=" + endpointId).then(
			(rows) => {
				if (!active) return;
				setItems(rows);
				setFailed(false);
			},
			() => {
				if (active) setFailed(true);
			},
		);

		return () => {
			active = false;
		};
	}, [endpointId, retry]);

	if (failed)
		return (
			<div className='flex flex-col items-start gap-3'>
				<p className='text-muted text-sm'>Couldn&apos;t load the middleware for this route.</p>
				<Button size='sm' variant='secondary' onPress={() => setRetry((value) => value + 1)}>
					Try again
				</Button>
			</div>
		);

	if (!items) return <ListSkeleton label='Loading middleware…' rows={3} />;

	return (
		<div className='flex min-w-0 flex-col gap-4'>
			<div className='grid min-w-0 items-stretch gap-4 lg:grid-cols-2'>
				{stages.map((stage) => (
					<Card key={stage} className='min-w-0'>
						<Card.Header>
							<Card.Title>{stageNames[stage]}</Card.Title>
							<Card.Description>Runs in this order, then the {stageNames[stage]} script</Card.Description>
						</Card.Header>
						<Card.Content>
							<ol className='flex min-w-0 flex-col gap-3'>
								{levels.map((level) => {
									const rows = items.filter((item) => item.stage === stage && item.scope.type === level.type);

									return (
										<li key={level.type} className='flex min-w-0 flex-col gap-1.5'>
											<span className='text-muted text-xs font-medium'>{level.label}</span>
											{rows.length ? (
												<ul className='flex min-w-0 flex-col gap-1.5'>
													{rows.map((item) => (
														<li key={item.id} className='border-border flex min-w-0 items-center gap-2 rounded-xl border px-3 py-2'>
															{level.type !== "endpoint" && <IconLock size={14} aria-label='Inherited' className='text-muted shrink-0' />}
															<span className='min-w-0 flex-1 truncate font-mono text-[0.8125rem]' title={item.name}>
																{item.name}
															</span>
															<span className='text-muted shrink-0 text-xs'>{!item.enabled ? "Off" : item.failurePolicy === "required" ? (item.requiredAction === "retry" ? "Required · stop and retry" : "Required · stop and fail") : "Optional · skip if it fails"}</span>
														</li>
													))}
												</ul>
											) : (
												<span className='border-border text-muted rounded-xl border border-dashed px-3 py-2 text-xs'>Nothing at this level</span>
											)}
										</li>
									);
								})}
							</ol>
						</Card.Content>
					</Card>
				))}
			</div>
			<Link href={"/code/endpoint/" + endpointId + "?projectId=" + projectId} className='button button--secondary self-start'>
				Manage middleware
			</Link>
		</div>
	);
}
