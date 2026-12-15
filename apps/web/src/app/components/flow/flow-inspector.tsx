"use client";

import { Button, Checkbox, CheckboxGroup, Chip, Label, TextField } from "@heroui/react";
import { IconTrash } from "@tabler/icons-react";
import Link from "next/link";
import { flowConditionSources, flowLaneNames, flowNodeCatalog, httpMethods, nodeTitle, verifyProviderNames, verifyProviders, type FlowCondition, type FlowDefinition, type FlowNode, type FlowNodeOf, type FlowProblem } from "@contracts/flow";
import { RuleNumber, RuleSelect } from "@components/request-condition-builder";
import { InspectorRow } from "@components/code-editor-panes";
import { PlainInput, PlainTextArea } from "@components/ui/plain-input";
import { actionNames, conditionSourcesFor, operatorNames, type AttributedDiagnostic } from "./flow-model";
import { stepIcons } from "./flow-step-node";

type FlowInspectorProps = {
	flow: FlowDefinition;
	node: FlowNode;
	problems: FlowProblem[];
	diagnostics: AttributedDiagnostic[];
	editable: boolean;
	/** Secret names bound to the route, so a Verify step can say whether its secret is set. */
	boundSecrets: string[];
	canManageSecrets: boolean;
	/** Target names of the route's destination, for the Deliver step. */
	targetNames: string[];
	destination?: string | null;
	onChange: (update: (node: FlowNode) => FlowNode) => void;
	onRemove: () => void;
};

/** "name: value" per line, as people write headers. */
function recordToLines(record: Record<string, string> | undefined, separator: string) {
	return Object.entries(record ?? {})
		.map(([key, value]) => (separator === ":" ? `${key}: ${value}` : `${key} ${separator} ${value}`))
		.join("\n");
}

function linesToRecord(text: string, separator: string): Record<string, string> | undefined {
	const record: Record<string, string> = {};
	for (const line of text.split("\n")) {
		if (!line.trim()) continue;
		const index = line.indexOf(separator);
		const key = (index < 0 ? line : line.slice(0, index)).trim();
		if (!key) continue;
		record[key] = index < 0 ? "" : line.slice(index + 1).trim();
	}

	return Object.keys(record).length ? record : undefined;
}

const sourceFields: Partial<Record<FlowCondition["source"], { label: string; placeholder: string }>> = {
	header: { label: "Header name", placeholder: "x-event-type" },
	body: { label: "Field path", placeholder: "type or items[0].id" },
	metadata: { label: "Metadata field", placeholder: "source" },
};

/** Changes a condition's source, keeping what still applies. */
function withSource(when: FlowCondition, source: FlowCondition["source"]): FlowCondition {
	const value = "value" in when ? when.value : undefined;
	switch (source) {
		case "method":
			return { source, operator: when.operator === "not_equals" ? "not_equals" : "equals", value: httpMethods.includes(value as (typeof httpMethods)[number]) ? (value as (typeof httpMethods)[number]) : "POST" };
		case "content_type":
			return { source, operator: when.operator === "exists" ? "contains" : when.operator, value: value ?? "json" };
		case "header":
		case "body":
		case "metadata":
			return {
				source,
				field: "field" in when ? when.field : source === "header" ? "x-event-type" : "type",
				operator: when.operator,
				...(when.operator === "exists" ? {} : { value: value ?? "" }),
			};
	}
}

function ConditionForm({ node, editable, onChange }: { node: FlowNodeOf<"condition">; editable: boolean; onChange: (when: FlowCondition) => void }) {
	const when = node.when;
	const sources = conditionSourcesFor(node.lane);
	const field = sourceFields[when.source];
	const operators = when.source === "method" ? (["equals", "not_equals"] as const) : when.source === "content_type" ? (["equals", "not_equals", "contains"] as const) : (["equals", "not_equals", "contains", "exists"] as const);

	return (
		<div className='flex min-w-0 flex-col gap-3'>
			<RuleSelect label='Look at' value={when.source} items={sources.map((source) => ({ key: source, label: flowConditionSources[source].label }))} onChange={(source) => onChange(withSource(when, source as FlowCondition["source"]))} disabled={!editable} />
			{field && "field" in when && (
				<TextField value={when.field} onChange={(value) => onChange({ ...when, field: value } as FlowCondition)} isDisabled={!editable}>
					<Label>{field.label}</Label>
					<PlainInput mono placeholder={field.placeholder} />
				</TextField>
			)}
			<RuleSelect
				label='Comparison'
				value={when.operator}
				items={operators.map((operator) => ({ key: operator, label: operatorNames[operator] }))}
				onChange={(operator) => {
					if (operator === "exists") {
						const rest = Object.fromEntries(Object.entries(when).filter(([key]) => key !== "value"));
						onChange({ ...rest, operator } as FlowCondition);
					} else onChange({ ...when, operator, value: "value" in when && when.value !== undefined ? when.value : "" } as FlowCondition);
				}}
				disabled={!editable}
			/>
			{when.operator !== "exists" &&
				(when.source === "method" ? (
					<RuleSelect label='Method' value={when.value} items={httpMethods.map((method) => ({ key: method, label: method }))} onChange={(value) => onChange({ ...when, value: value as (typeof httpMethods)[number] })} disabled={!editable} />
				) : (
					<TextField value={"value" in when ? (when.value ?? "") : ""} onChange={(value) => onChange({ ...when, value } as FlowCondition)} isDisabled={!editable}>
						<Label>Value</Label>
						<PlainInput mono />
					</TextField>
				))}
		</div>
	);
}

function RespondForm({ node, editable, onChange }: { node: FlowNodeOf<"respond">; editable: boolean; onChange: (node: FlowNodeOf<"respond">) => void }) {
	const response = node.response;

	return (
		<div className='flex min-w-0 flex-col gap-3'>
			<RuleSelect
				label='What happens'
				value={node.action}
				items={[
					{ key: "accept", label: actionNames.accept, description: "The event is stored and delivered." },
					{ key: "reject", label: actionNames.reject, description: "Nothing is stored." },
					{ key: "respondOnly", label: actionNames.respondOnly, description: "For challenges and health checks." },
				]}
				onChange={(action) => onChange(action === "accept" ? { ...node, action } : { ...node, action: action as "reject" | "respondOnly", metadata: undefined })}
				disabled={!editable}
			/>
			<RuleNumber label='HTTP status' value={response.status} min={200} max={599} onChange={(status) => onChange({ ...node, response: { ...response, status } })} />
			<TextField value={response.contentType} onChange={(contentType) => onChange({ ...node, response: { ...response, contentType } })} isDisabled={!editable}>
				<Label>Content type</Label>
				<PlainInput mono placeholder='text/plain' />
			</TextField>
			<TextField value={response.body} onChange={(body) => onChange({ ...node, response: { ...response, body } })} isDisabled={!editable}>
				<Label>Response body</Label>
				<PlainTextArea mono rows={3} />
			</TextField>
			<TextField value={recordToLines(response.headers, ":")} onChange={(text) => onChange({ ...node, response: { ...response, headers: linesToRecord(text, ":") } })} isDisabled={!editable}>
				<Label>Response headers (name: value per line)</Label>
				<PlainTextArea mono rows={2} placeholder='x-request-id: {{...}}' />
			</TextField>
			{node.action === "accept" && (
				<TextField value={recordToLines(node.metadata, "=")} onChange={(text) => onChange({ ...node, metadata: linesToRecord(text, "=") })} isDisabled={!editable}>
					<Label>Event metadata (name = value per line)</Label>
					<PlainTextArea mono rows={2} placeholder='source = stripe' />
					<p className='text-muted text-xs'>Stored with the event; routing rules and later steps can read it.</p>
				</TextField>
			)}
		</div>
	);
}

type VerifyFormProps = {
	node: FlowNodeOf<"verify">;
	editable: boolean;
	boundSecrets: string[];
	canManageSecrets: boolean;
	failedConnected: boolean;
	onChange: (node: FlowNodeOf<"verify">) => void;
};

function VerifyForm({ node, editable, boundSecrets, canManageSecrets, failedConnected, onChange }: VerifyFormProps) {
	const defaults: Record<(typeof verifyProviders)[number], string> = { stripe: "STRIPE_WEBHOOK_SECRET", twitch: "TWITCH_WEBHOOK_SECRET", hmac: "SIGNING_SECRET" };
	const unset = node.secret && !boundSecrets.includes(node.secret);

	return (
		<div className='flex min-w-0 flex-col gap-3'>
			<RuleSelect
				label='Provider'
				value={node.provider}
				items={verifyProviders.map((provider) => ({ key: provider, label: verifyProviderNames[provider] }))}
				onChange={(provider) => {
					const next = provider as (typeof verifyProviders)[number];
					onChange({
						...node,
						provider: next,
						secret: Object.values(defaults).includes(node.secret) ? defaults[next] : node.secret,
						header: next === "hmac" ? (node.header ?? "x-payloadbay-signature") : undefined,
					});
				}}
				disabled={!editable}
			/>
			{node.provider === "twitch" && <p className='text-muted text-xs'>Answers Twitch&apos;s verification challenge on its own, so the subscription can be confirmed.</p>}
			{node.provider === "hmac" && (
				<TextField value={node.header ?? ""} onChange={(header) => onChange({ ...node, header })} isDisabled={!editable}>
					<Label>Signature header</Label>
					<PlainInput mono placeholder='x-payloadbay-signature' />
					<p className='text-muted text-xs'>Carries the hex HMAC SHA-256 of the raw body.</p>
				</TextField>
			)}
			<TextField value={node.secret} onChange={(secret) => onChange({ ...node, secret })} isDisabled={!editable} isInvalid={Boolean(unset)}>
				<Label>Secret name</Label>
				<PlainInput mono placeholder={defaults[node.provider]} />
				<p className={unset ? "text-warning text-xs" : "text-muted text-xs"}>
					{unset ? (
						<>
							Not set for this route yet; every request is refused until it is.{" "}
							{canManageSecrets && (
								<Link href={`?section=secrets&new=${encodeURIComponent(node.secret)}`} className='link'>
									Add {node.secret}
								</Link>
							)}
						</>
					) : (
						"Read from the route's secrets."
					)}
				</p>
			</TextField>
			{!failedConnected && (
				<div className='flex min-w-0 flex-col gap-2'>
					<p className='text-sm font-medium'>When the signature fails</p>
					<p className='text-muted text-xs'>Connect the Failed outlet to decide with other steps; otherwise the request is rejected with this answer.</p>
					<RuleNumber label='HTTP status' value={node.failure?.status ?? 401} min={400} max={599} onChange={(status) => onChange({ ...node, failure: { status, body: node.failure?.body ?? "Invalid signature" } })} />
					<TextField value={node.failure?.body ?? "Invalid signature"} onChange={(body) => onChange({ ...node, failure: { status: node.failure?.status ?? 401, body } })} isDisabled={!editable}>
						<Label>Response body</Label>
						<PlainInput />
					</TextField>
				</div>
			)}
		</div>
	);
}

type DeliverFormProps = {
	node: FlowNodeOf<"deliver">;
	editable: boolean;
	targetNames: string[];
	destination?: string | null;
	onChange: (node: FlowNodeOf<"deliver">) => void;
};

function DeliverForm({ node, editable, targetNames, destination, onChange }: DeliverFormProps) {
	const chosen = node.targets !== undefined;

	return (
		<div className='flex min-w-0 flex-col gap-3'>
			<RuleSelect
				label='Targets'
				value={chosen ? "some" : "all"}
				items={[
					{ key: "all", label: destination ? `Let ${destination} decide` : "Let the destination decide", description: "Its routing rules pick the targets." },
					{ key: "some", label: "Only the targets named here", description: "Skips the destination's routing rules." },
				]}
				onChange={(value) => onChange(value === "all" ? { ...node, targets: undefined } : { ...node, targets: node.targets ?? (targetNames.length ? [targetNames[0]] : ["primary"]) })}
				disabled={!editable}
			/>
			{chosen &&
				(targetNames.length ? (
					<CheckboxGroup aria-label='Targets' variant='secondary' value={node.targets ?? []} isDisabled={!editable} onChange={(values) => onChange({ ...node, targets: values.length ? values : node.targets })} className='flex min-w-0 flex-col gap-1.5'>
						{targetNames.map((name) => (
							<Checkbox key={name} value={name} variant='secondary'>
								<Checkbox.Content>
									<Checkbox.Control>
										<Checkbox.Indicator />
									</Checkbox.Control>
									<Label className='font-mono text-sm'>{name}</Label>
								</Checkbox.Content>
							</Checkbox>
						))}
					</CheckboxGroup>
				) : (
					<TextField
						value={(node.targets ?? []).join("\n")}
						onChange={(text) =>
							onChange({
								...node,
								targets: text
									.split("\n")
									.map((line) => line.trim())
									.filter(Boolean),
							})
						}
						isDisabled={!editable}
					>
						<Label>Target names (one per line)</Label>
						<PlainTextArea mono rows={3} />
					</TextField>
				))}
		</div>
	);
}

/** The settings of the selected step. Code itself is edited under the canvas, where it has room. */
export function FlowInspector({ flow, node, problems, diagnostics, editable, boundSecrets, canManageSecrets, targetNames, destination, onChange, onRemove }: FlowInspectorProps) {
	const info = flowNodeCatalog[node.type];
	const StepIcon = stepIcons[node.type];

	const update = <T extends FlowNode>(next: T) => onChange(() => next);

	const failedConnected = flow.edges.some((edge) => edge.from === node.id && edge.port === "failed");

	return (
		<div className='flex min-w-0 flex-col gap-4' aria-label={`Settings of ${nodeTitle(node)}`} role='region'>
			<div className='flex min-w-0 items-start gap-3'>
				<span className='bg-surface-secondary text-muted flex size-9 shrink-0 items-center justify-center rounded-lg'>
					<StepIcon size={20} aria-hidden='true' />
				</span>
				<div className='min-w-0 flex-1'>
					<h3 className='truncate text-base font-semibold'>{info.title}</h3>
					<p className='text-muted text-xs'>{info.description}</p>
				</div>
			</div>
			<dl className='flex min-w-0 flex-col gap-1'>
				<InspectorRow label='Lane'>{flowLaneNames[node.lane]}</InspectorRow>
				<InspectorRow label='Id'>
					<span className='font-mono text-xs'>{node.id}</span>
				</InspectorRow>
			</dl>
			{!info.start && (
				<TextField value={node.label ?? ""} onChange={(label) => onChange((previous) => ({ ...previous, label: label.trim() ? label : undefined }))} isDisabled={!editable}>
					<Label>Step name</Label>
					<PlainInput placeholder={info.title} />
				</TextField>
			)}
			{node.type === "webhook" && (
				<CheckboxGroup aria-label='Methods' variant='secondary' value={node.methods} isDisabled={!editable} onChange={(values) => update({ ...node, methods: httpMethods.filter((method) => values.includes(method)) })} className='flex min-w-0 flex-col gap-1.5'>
					<p className='text-sm font-medium'>Accepted methods</p>
					<p className='text-muted text-xs'>Requests with another method get 405.</p>
					<div className='grid grid-cols-2 gap-1.5'>
						{httpMethods.map((method) => (
							<Checkbox key={method} value={method} variant='secondary'>
								<Checkbox.Content>
									<Checkbox.Control>
										<Checkbox.Indicator />
									</Checkbox.Control>
									<Label className='font-mono text-sm'>{method}</Label>
								</Checkbox.Content>
							</Checkbox>
						))}
					</div>
				</CheckboxGroup>
			)}
			{node.type === "event" && <p className='text-muted text-sm'>Runs once per accepted event, after the sender got its answer. Nothing to set here.</p>}
			{node.type === "verify" && <VerifyForm node={node} editable={editable} boundSecrets={boundSecrets} canManageSecrets={canManageSecrets} failedConnected={failedConnected} onChange={update} />}
			{node.type === "condition" && <ConditionForm node={node} editable={editable} onChange={(when) => update({ ...node, when })} />}
			{node.type === "code" && (
				<p className='text-muted text-sm'>
					Edit the code under the canvas. Return <code className='font-mono text-xs'>ctx.continue()</code> to follow the Next outlet, optionally with changes, or decide right here with the lane&apos;s other outcomes.
				</p>
			)}
			{node.type === "script" && <p className='text-muted text-sm'>The whole lane as one script file, edited under the canvas. It exports the method handlers (ingress) or the default processing function.</p>}
			{node.type === "respond" && <RespondForm node={node} editable={editable} onChange={update} />}
			{node.type === "deliver" && <DeliverForm node={node} editable={editable} targetNames={targetNames} destination={destination} onChange={update} />}
			{node.type === "drop" && (
				<TextField value={node.reason} onChange={(reason) => update({ ...node, reason })} isDisabled={!editable}>
					<Label>Reason</Label>
					<PlainInput mono placeholder='not_needed' />
					<p className='text-muted text-xs'>Shown with the event as why it wasn&apos;t delivered.</p>
				</TextField>
			)}
			{node.type === "retry" && (
				<div className='flex min-w-0 flex-col gap-3'>
					<TextField value={node.reason} onChange={(reason) => update({ ...node, reason })} isDisabled={!editable}>
						<Label>Reason</Label>
						<PlainInput mono placeholder='not_ready' />
					</TextField>
					<RuleSelect
						label='Pause'
						value={node.delayMs === undefined ? "backoff" : "fixed"}
						items={[
							{ key: "backoff", label: "Back off (1 s, 2 s, 4 s…)" },
							{ key: "fixed", label: "A fixed pause" },
						]}
						onChange={(value) => update({ ...node, delayMs: value === "fixed" ? (node.delayMs ?? 60000) : undefined })}
						disabled={!editable}
					/>
					{node.delayMs !== undefined && <RuleNumber label='Seconds' value={Math.round(node.delayMs / 1000)} min={0} max={3600} onChange={(seconds) => update({ ...node, delayMs: seconds * 1000 })} />}
				</div>
			)}
			{(problems.length > 0 || diagnostics.length > 0) && (
				<ul aria-label='Problems of this step' className='text-danger flex min-w-0 flex-col gap-1 text-sm'>
					{problems.map((problem, index) => (
						<li key={"p" + index} className='break-words'>
							{problem.message}
						</li>
					))}
					{diagnostics.map((item, index) => (
						<li key={"d" + index} className='break-words'>
							Line {item.line}: {item.diagnostic.message}
						</li>
					))}
				</ul>
			)}
			{info.start ? (
				<Chip size='sm' variant='soft' className='self-start'>
					Fixed start of the lane
				</Chip>
			) : (
				editable && (
					<Button variant='danger-soft' size='sm' className='self-start' onPress={onRemove}>
						<IconTrash size={16} aria-hidden='true' />
						Remove step
					</Button>
				)
			)}
		</div>
	);
}
