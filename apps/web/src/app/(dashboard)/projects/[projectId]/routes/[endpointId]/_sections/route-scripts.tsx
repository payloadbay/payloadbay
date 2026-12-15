"use client";

import { useCallback, useEffect, useState } from "react";
import { Button, Chip, Dropdown, Label, Tabs, Tooltip } from "@heroui/react";
import { IconDeviceFloppy, IconHistory, IconRocket, IconTemplate } from "@tabler/icons-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { CodeEditor } from "@components/code-editor";
import { HelperImportPicker } from "@components/helper-import-picker";
import { ScriptingGuide } from "@components/scripting-guide";
import { ConfirmDialog } from "@components/ui/confirm-dialog";
import { Page } from "@components/ui/page-header";
import { ProblemAlert } from "@components/ui/problem-alert";
import { api } from "@lib/api-client";
import { notify } from "@lib/feedback";
import { formatScript } from "@lib/script-document";
import { pluralize } from "@lib/format";
import { hmacHttpTemplate } from "@sdk/templates/hmac";
import { unverifiedHttpTemplate } from "@sdk/templates/unverified";
import { stripeTemplate } from "@sdk/templates/stripe";
import { twitchTemplate } from "@sdk/templates/twitch";
import { RestrictedSection } from "./restricted-section";
import { scriptsOffDocs, scriptsOffMessage } from "./route-publications";
import { missingSecrets, stageNames, stages, type RouteWorkspace, type Stage } from "./route-types";

/** Ingress templates check provider signatures; the description says which secret each one needs. */
export const ingressTemplates = [
	{
		id: "stripe",
		name: "Stripe",
		description: "Verifies Stripe signatures. Needs STRIPE_WEBHOOK_SECRET.",
		source: stripeTemplate.source,
	},
	{
		id: "hmac",
		name: "Generic HMAC SHA-256",
		description: "Verifies x-payloadbay-signature. Needs SIGNING_SECRET.",
		source: hmacHttpTemplate.source,
	},
	{
		id: "twitch",
		name: "Twitch EventSub",
		description: "Verifies EventSub signatures and answers challenges. Needs TWITCH_WEBHOOK_SECRET.",
		source: twitchTemplate.source,
	},
	{
		id: "unverified",
		name: "Explicitly unverified",
		description: "Accepts every request without checking a signature.",
		source: unverifiedHttpTemplate.source,
	},
] as const;

type Template = (typeof ingressTemplates)[number];

const stageDescriptions: Record<Stage, string> = {
	ingress: "Checks each request and decides the HTTP response.",
	processing: "Runs for each accepted event and decides what is delivered.",
};

export function RouteScripts({ workspace }: { workspace: RouteWorkspace }) {
	const { route, drafts, savedDrafts, projectId, endpointId, busy, can, changes, history, scriptsEnabled } = workspace;

	const router = useRouter();
	const search = useSearchParams();

	const requestedStage = search.get("stage");
	const openTemplates = search.get("templates") === "1";

	// "Verify a provider signature" on Request protection lands here with the ingress template menu open.
	const [tab, setTab] = useState<Stage>(requestedStage === "processing" && !openTemplates ? "processing" : "ingress");
	const [templatesOpen, setTemplatesOpen] = useState(openTemplates);
	const [replacing, setReplacing] = useState<Template | null>(null);
	const [problems, setProblems] = useState<Record<Stage, number>>({ ingress: 0, processing: 0 });

	// The menu is open already; drop the parameter so a reload doesn't open it again.
	useEffect(() => {
		if (openTemplates) router.replace("?section=code");
	}, [openTemplates, router]);

	const reportIngress = useCallback((count: number) => setProblems((previous) => (previous.ingress === count ? previous : { ...previous, ingress: count })), []);

	const reportProcessing = useCallback((count: number) => setProblems((previous) => (previous.processing === count ? previous : { ...previous, processing: count })), []);

	// Target names of the destination, so ctx.setTarget("name") can be copied exactly instead of looked up elsewhere.
	const [targetNames, setTargetNames] = useState<string[]>([]);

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

	async function copyTarget(name: string) {
		const call = `ctx.setTarget(${JSON.stringify(name)})`;
		try {
			await navigator.clipboard.writeText(call);
			notify.done("Copied " + call);
		} catch {
			notify.failed("Couldn't copy", { description: call });
		}
	}

	const editable = can("code.edit");
	const groupName = route.forwardGroupName ?? "its destination";
	const description = route.forwardGroupId ? `Optional scripts that check each request and prepare each event before it's delivered to ${groupName}.` : "Code that runs for every event this route receives.";

	if (!drafts || !savedDrafts)
		return (
			<Page title='Scripts' description={description}>
				<RestrictedSection title="You can't read this route's code" permission='Read code' scopeName={workspace.projectName} />
			</Page>
		);

	async function applyTemplate(template: Template) {
		if (!drafts) return;
		const previous = drafts.ingress.body;
		try {
			const body = await formatScript(template.source);
			workspace.setDrafts((current) => ({ ...current, ingress: { ...current.ingress, body } }));
			// Replacing code is reversible: Undo here, or Cmd+Z in the editor.
			notify.done(`${template.name} template applied`, previous.trim() ? { undo: () => workspace.setDrafts((current) => ({ ...current, ingress: { ...current.ingress, body: previous } })) } : undefined);
		} catch (cause) {
			notify.failed("Couldn't load the template", { description: cause instanceof Error ? cause.message : undefined });
		}
	}

	async function chooseTemplate(id: string) {
		const template = ingressTemplates.find((item) => item.id === id);
		if (!template || !drafts) return;
		const current = drafts.ingress.body.trim();
		if (current && current !== (await formatScript(template.source).catch(() => template.source)).trim()) setReplacing(template);
		else await applyTemplate(template);
	}

	const unsaved = stages.some((stage) => JSON.stringify(drafts[stage]) !== JSON.stringify(savedDrafts[stage]));
	const currentVersion = history.find((publication) => publication.id === route.activePublicationId);
	const pending = unsaved || !route.activePublicationId || (changes?.count ?? 0) > 0;
	const problemCount = problems.ingress + problems.processing;
	const unset = missingSecrets(drafts);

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
						<Button variant='secondary' isPending={busy} isDisabled={busy} onPress={() => void workspace.save(true)}>
							<IconDeviceFloppy size={18} aria-hidden='true' />
							Save draft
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
			{!scriptsEnabled && <ProblemAlert status='warning' title={scriptsOffMessage} cause='You can still write and save drafts. Routes without scripts deliver requests as received.' action={{ label: "How to turn scripts on", href: scriptsOffDocs }} />}

			<Tabs className='min-w-0 w-full' selectedKey={tab} onSelectionChange={(key) => setTab(key as Stage)}>
				<Tabs.ListContainer>
					<Tabs.List aria-label='Scripts'>
						{stages.map((stage) => (
							<Tabs.Tab key={stage} id={stage}>
								{stageNames[stage]}
								{JSON.stringify(drafts[stage]) !== JSON.stringify(savedDrafts[stage]) && <span aria-label='Unsaved changes' className='bg-warning ml-1.5 size-1.5 rounded-full' />}
								<Tabs.Indicator />
							</Tabs.Tab>
						))}
					</Tabs.List>
				</Tabs.ListContainer>
				{stages.map((stage) => {
					const missing = unset.filter((item) => item.stage === stage);

					return (
						<Tabs.Panel key={stage} id={stage} className='flex min-w-0 flex-col gap-3 pt-4'>
							<div className='flex min-w-0 flex-wrap items-end justify-between gap-3'>
								<p className='text-muted min-w-0 flex-[1_1_16rem] text-sm'>
									{route.forwardGroupId && stage === "ingress" ? (
										<>
											Leave it empty to accept every request and deliver it to {groupName}. To send events to different targets by header or body field, add a routing rule to {groupName}. Use <code className='font-mono text-xs'>ctx.setTarget(&quot;name&quot;)</code> only when the choice needs code.
										</>
									) : route.forwardGroupId ? (
										<>
											Leave it empty to deliver each event unchanged. Return <code className='font-mono text-xs'>ctx.complete()</code> to deliver it to {groupName}, optionally with a new body, or call <code className='font-mono text-xs'>ctx.setTarget(&quot;name&quot;)</code> first.
										</>
									) : (
										stageDescriptions[stage]
									)}{" "}
									<Link href={"/code/endpoint/" + endpointId + "?projectId=" + projectId} className='link'>
										Middleware
									</Link>{" "}
									runs before it.
								</p>
								{route.forwardGroupId && targetNames.length > 0 && (
									<div aria-label={`Targets of ${groupName}`} role='group' className='order-last flex min-w-0 basis-full flex-wrap items-center gap-1.5'>
										<span className='text-muted text-xs'>Targets:</span>
										{targetNames.map((name) => (
											<Tooltip key={name} delay={300}>
												<Button size='sm' variant='tertiary' className='h-6 px-2 font-mono text-xs' aria-label={`Copy ctx.setTarget for ${name}`} onPress={() => void copyTarget(name)}>
													{name}
												</Button>
												<Tooltip.Content>Copy ctx.setTarget(&quot;{name}&quot;)</Tooltip.Content>
											</Tooltip>
										))}
									</div>
								)}
								<div className='flex min-w-0 flex-wrap items-end gap-2'>
									{/* Templates check provider signatures, so they belong to ingress. A menu, not a select: choosing one is an action. */}
									{editable && stage === "ingress" && (
										<Dropdown isOpen={templatesOpen} onOpenChange={setTemplatesOpen}>
											<Button size='sm' variant='secondary' isDisabled={busy}>
												<IconTemplate size={16} aria-hidden='true' />
												Templates
											</Button>
											<Dropdown.Popover placement='bottom end'>
												<Dropdown.Menu aria-label='Ingress templates' onAction={(key) => void chooseTemplate(String(key))}>
													{ingressTemplates.map((template) => (
														<Dropdown.Item key={template.id} id={template.id} textValue={template.name}>
															<span className='flex min-w-0 flex-col'>
																<Label>{template.name}</Label>
																<span className='text-muted text-xs'>{template.description}</span>
															</span>
														</Dropdown.Item>
													))}
												</Dropdown.Menu>
											</Dropdown.Popover>
										</Dropdown>
									)}
									<HelperImportPicker scope={{ type: "project", id: projectId }} body={drafts[stage].body} disabled={!editable || busy} onImport={(body, name, id) => workspace.setDrafts((previous) => ({ ...previous, [stage]: { ...previous[stage], body, shared_bindings: { ...previous[stage].shared_bindings, [name]: id } } }))} />
									<ScriptingGuide />
								</div>
							</div>
							<CodeEditor
								label={stage === "ingress" ? "Ingress code" : "Processing code"}
								value={drafts[stage].body}
								helperScope={{ type: "project", id: projectId }}
								bindings={drafts[stage].shared_bindings}
								diagnostics={workspace.diagnostics.filter((diagnostic) => diagnostic.sourceId === stage)}
								onSave={editable && !busy ? () => void workspace.save(false, stage) : undefined}
								onChange={(body) => workspace.setDrafts((previous) => ({ ...previous, [stage]: { ...previous[stage], body } }))}
								onProblemsChange={stage === "ingress" ? reportIngress : reportProcessing}
								readOnly={!editable || busy}
								heightClassName='h-[min(36rem,70dvh)]'
								status={JSON.stringify(drafts[stage]) !== JSON.stringify(savedDrafts[stage]) ? "Not saved yet" : "Saved"}
							/>
							{missing.length > 0 && (
								<p className='text-warning min-w-0 text-sm'>
									This script reads {missing.map((item) => item.name).join(", ")}, which {missing.length === 1 ? "isn't" : "aren't"} set for this route yet. It rejects every request until {missing.length === 1 ? "it is" : "they are"}.{" "}
									{can("secrets.manage") && (
										<Link href={`?section=secrets&new=${encodeURIComponent(missing[0].name)}`} className='link'>
											Add {missing[0].name}
										</Link>
									)}
								</p>
							)}
						</Tabs.Panel>
					);
				})}
			</Tabs>

			{replacing && (
				<ConfirmDialog isOpen onClose={() => setReplacing(null)} status='warning' title={`Replace the ingress script with the ${replacing.name} template?`} confirmLabel='Replace script' onConfirm={() => applyTemplate(replacing)}>
					Your current ingress code is replaced. You can undo it right after.
				</ConfirmDialog>
			)}
		</Page>
	);
}
