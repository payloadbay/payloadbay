"use client";

import { use, useState, type ReactNode } from "react";
import { Button, Description, Dropdown, FieldError, Label, ListBox, Select, Switch, TextField } from "@heroui/react";
import { IconAlertTriangle, IconKey, IconPlus, IconX } from "@tabler/icons-react";
import { alertUrlProblem } from "@contracts/alert-channels";
import { conditionOperatorNames, httpMethods, messageChannelNames, templatePaths, verifyProviderNames, webhookAnswer, type ConditionOperator, type FlowDefinition, type FlowNode, type FlowNodeOf, type FlowResponse, type MessageChannel, type VerifyProvider } from "@contracts/flow";
import { CodeEditor } from "@components/code-editor";
import { CodeBlock } from "@components/ui/content";
import { CopyableValue } from "@components/ui/copyable-value";
import { PlainInput } from "@components/ui/plain-input";
import { Segment } from "@components/ui/segment";
import { Tooltip } from "@components/ui/tooltip";
import { OptionLabel } from "@components/ui/option-label";
import { api, ApiFailure } from "@lib/api-client";
import { cn } from "@lib/cn";
import { notify } from "@lib/feedback";
import { pluralize } from "@lib/format";
import { formatDelay, inBackground, needOf, type FlowResources } from "./flow-model";
import { DataGroup, ValueTree } from "./flow-data";
import { NodeIcon } from "./flow-icons";
import { missingPath, renderTemplate, templateIssue, type FlowRequest, type FlowRun, type FlowScope } from "./flow-run";
import { FieldRegistry, TemplateField, valueDragType } from "./template-field";

export type Connection = {
	id: string;
	name: string;
	preset: string;
	host: string | null;
	canManage: boolean;
};

export type Destination = { id: string; name: string; targets: { id: string; name: string; deliveryUrl: string | null }[] };

/** Everything a node's dialog reads and does, provided by the flow page. */
export type FlowEnv = {
	projectId: string;
	endpointId: string;
	flow: FlowDefinition;
	readOnly: boolean;
	resources: FlowResources;
	connections: Connection[];
	destinations: Destination[];
	destination: Destination | null;
	request: FlowRequest | null;
	/** The route's requests aren't known yet. */
	loading: boolean;
	/** The current request through the current draft. */
	run: FlowRun | null;
	/** The same request, led to a node on a path it doesn't take. */
	runToward: (id: string) => FlowRun | null;
	address: string;
	listening: boolean;
	timedOut: boolean;
	testing: boolean;
	can: {
		secrets: boolean;
		connections: boolean;
		destinations: boolean;
		test: boolean;
	};
	update: (id: string, update: (node: FlowNode) => FlowNode) => void;
	open: (id: string) => void;
	listen: () => void;
	stop: () => void;
	useExample: () => void;
	test: () => Promise<void>;
	reloadResources: () => Promise<void>;
	chooseDestination: (groupId: string) => Promise<void>;
	connectApp: (name: string, url: string) => Promise<void>;
	/** Whether the code changed since it last ran with this request. */
	codeStale: (node: FlowNode) => boolean;
};

export type SetupPage = { kind: "connect"; channel: MessageChannel } | { kind: "replace" } | { kind: "secret"; name?: string } | { kind: "destination" };

export const pageTitle = (page: SetupPage) => (page.kind === "connect" ? `Connect ${messageChannelNames[page.channel]}` : page.kind === "replace" ? "Replace webhook URL" : page.kind === "secret" ? (page.name ? `Add the secret ${page.name}` : "Add signing secret") : "Connect your app");

const failure = (cause: unknown) => (cause instanceof ApiFailure || cause instanceof Error ? cause.message : "Try again.");

function Hint({ tone, children, id }: { tone?: "warning" | "danger"; children: ReactNode; id?: string }) {
	if (!children) return null;

	return (
		<p id={id} className={cn("mt-1.5 text-xs wrap-anywhere", tone === "danger" ? "text-danger" : tone === "warning" ? "text-warning" : "text-muted")}>
			{children}
		</p>
	);
}

/** A field's label row: the label, "Optional" after it, and small actions on the right. */
function FieldLabel({ children, extra, optional }: { children: ReactNode; extra?: ReactNode; optional?: boolean }) {
	return (
		<div className='mb-1.5 flex min-h-6 min-w-0 items-center gap-2'>
			<span className='text-sm font-medium'>
				{children}
				{optional && <span className='text-muted ms-1.5 text-xs font-normal'>Optional</span>}
			</span>
			<span className='flex-1' />
			{extra}
		</div>
	);
}

function Field({ children, className }: { children: ReactNode; className?: string }) {
	return <div className={cn("min-w-0", className)}>{children}</div>;
}

/** A small action in a field's label row. */
function LabelAction({ children, onPress }: { children: ReactNode; onPress: () => void }) {
	return (
		<Button size='sm' variant='ghost' className='text-muted hover:text-foreground h-6 min-w-0 rounded-md px-1.5 text-xs' onPress={onPress}>
			{children}
		</Button>
	);
}

/** Stands in for a select while there is nothing to choose yet: the same shape, with what to create. */
type CreateButtonProps = {
	children: ReactNode;
	icon?: ReactNode;
	isDisabled?: boolean;
	onPress: () => void;
};

function CreateButton({ children, icon, isDisabled, onPress }: CreateButtonProps) {
	return (
		<Button variant='secondary' fullWidth isDisabled={isDisabled} onPress={onPress} className='h-9 justify-start rounded-xl px-3 font-normal'>
			{icon}
			<span className='min-w-0 truncate'>{children}</span>
			<IconPlus size={16} aria-hidden='true' className='text-muted ms-auto shrink-0' />
		</Button>
	);
}

type ChoiceOption = {
	id: string;
	label: string;
	description?: string;
	icon?: ReactNode;
};

type ChoiceProps = {
	label: string;
	value: string | null;
	options: ChoiceOption[];
	onChange: (id: string) => void;
	placeholder?: string;
	hideLabel?: boolean;
	isDisabled?: boolean;
	className?: string;
	/** A last entry that creates a new one, such as "New connection…". */
	create?: { label: string; onCreate: () => void };
};

const createId = "\u0000create";

function Choice({ label, value, options, onChange, placeholder, hideLabel, isDisabled, className, create }: ChoiceProps) {
	return (
		<Select
			variant='secondary'
			aria-label={hideLabel ? label : undefined}
			placeholder={placeholder}
			value={value}
			onChange={(key) => {
				if (key === createId) create?.onCreate();
				else if (key !== null) onChange(String(key));
			}}
			isDisabled={isDisabled}
			className={cn("w-full min-w-0 gap-1.5", className)}
		>
			{!hideLabel && <Label>{label}</Label>}
			<Select.Trigger>
				<Select.Value className='truncate' />
				<Select.Indicator />
			</Select.Trigger>
			<Select.Popover>
				<ListBox>
					{options.map((option) => (
						<ListBox.Item key={option.id} id={option.id} textValue={option.label}>
							{option.icon}
							{option.description ? (
								<span className='flex min-w-0 flex-col'>
									<OptionLabel>{option.label}</OptionLabel>
									<Description>{option.description}</Description>
								</span>
							) : (
								option.label
							)}
							<ListBox.ItemIndicator />
						</ListBox.Item>
					))}
					{create ? (
						<ListBox.Item key={createId} id={createId} textValue={create.label} className='border-separator mt-1 rounded-t-none border-t'>
							<IconPlus size={16} aria-hidden='true' className='text-accent shrink-0' />
							<span className='text-accent font-medium'>{create.label}</span>
						</ListBox.Item>
					) : null}
				</ListBox>
			</Select.Popover>
		</Select>
	);
}

/** A status: one of the usual codes, or worked out from the request's values. */
type StatusFieldProps = {
	status: FlowResponse["status"];
	codes: number[];
	scope: FlowScope | null;
	readOnly: boolean;
	onChange: (status: FlowResponse["status"]) => void;
};

function StatusField({ status, codes, scope, readOnly, onChange }: StatusFieldProps) {
	const fromData = typeof status === "string";
	const plain = fromData ? /^\{\{\s*(\d{3})\s*\}\}$/.exec(status)?.[1] : undefined;

	return (
		<Field>
			<FieldLabel
				extra={
					!readOnly && (
						<Segment
							label='How the status is set'
							value={fromData ? "data" : "fixed"}
							onChange={(mode) => onChange(mode === "data" ? `{{ ${status} }}` : plain && codes.includes(Number(plain)) ? Number(plain) : codes[0])}
							items={[
								{ id: "fixed", label: "Fixed" },
								{ id: "data", label: "Expression" },
							]}
							className='p-0.5'
							itemClassName='min-h-6 px-2.5 py-0.5 text-xs'
						/>
					)
				}
			>
				Status
			</FieldLabel>
			{fromData ? (
				<>
					<TemplateField name='status' label='Status' placeholder='{{ body.paid ? 200 : 402 }}' value={status} scope={scope} readOnly={readOnly} onChange={(value) => onChange(value)} />
					<Preview template={status} scope={scope} />
					<Hint>Anything inside {"{{ }}"} is JavaScript.</Hint>
				</>
			) : (
				<Choice label='Status' hideLabel value={String(status)} options={statusOptions(codes)} isDisabled={readOnly} onChange={(value) => onChange(Number(value))} />
			)}
		</Field>
	);
}

/** The values a node can read, as groups: what earlier nodes added, then the request. */
export function ScopeGroups({ scope, groups, onPick }: { scope: FlowScope; groups: { title: string; node: FlowNode; added: Record<string, unknown> }[]; onPick?: (path: string) => void }) {
	const count = (value: unknown) => (value && typeof value === "object" ? Object.keys(value).length : 0);

	return (
		<>
			{groups.map((group) => (
				<DataGroup key={group.node.id} title={group.title} icon={<NodeIcon node={group.node} size={16} />} count={pluralize(count(group.added), "field")}>
					<ValueTree value={group.added} path='data' onPick={onPick} />
				</DataGroup>
			))}
			{scope.metadata && Object.keys(scope.metadata).length > 0 && (
				<DataGroup title='Saved with the event' count={pluralize(count(scope.metadata), "field")}>
					<ValueTree value={scope.metadata} path='metadata' onPick={onPick} />
				</DataGroup>
			)}
			<DataGroup title='Body' count={typeof scope.body === "object" && scope.body !== null ? pluralize(count(scope.body), "field") : "text"}>
				{typeof scope.body === "object" && scope.body !== null ? (
					<ValueTree value={scope.body} path='body' onPick={onPick} />
				) : (
					<button type='button' disabled={!onPick} onClick={() => onPick?.("body")} className='hover:bg-default w-full truncate rounded-lg px-2 py-1.5 text-left font-mono text-[13px]'>
						{String(scope.body ?? "") || "empty"}
					</button>
				)}
			</DataGroup>
			<DataGroup title='Headers' count={pluralize(count(scope.headers), "header")} defaultOpen={false}>
				<ValueTree value={scope.headers} path='headers' onPick={onPick} />
			</DataGroup>
		</>
	);
}

/** One line under a field with values: what it becomes for this request. The full text is in the tooltip. */
function Preview({ template, scope, suffix }: { template: string; scope: FlowScope | null; suffix?: string }) {
	if (!scope || !template.includes("{{")) return null;
	const missing = missingPath(scope, template);
	if (missing)
		return (
			<Hint tone='warning'>
				{missing
					.split(/[.[\]]+/)
					.filter(Boolean)
					.at(-1)}{" "}
				isn&apos;t in this request. It stays empty.
			</Hint>
		);
	const issue = templateIssue(scope, template);
	if (issue) return <Hint tone={issue.tone === "warning" ? "warning" : undefined}>{issue.text}</Hint>;
	const result = renderTemplate(scope, template);
	const first = result.split("\n")[0];

	return (
		<p title={result} className='text-muted mt-1.5 truncate font-mono text-xs'>
			{result ? `${first}${first !== result ? " …" : ""}` : <span className='italic'>empty</span>}
			{suffix && <span className='font-sans'>{suffix}</span>}
		</p>
	);
}

export const statusNames: Record<number, string> = {
	200: "200 OK",
	201: "201 Created",
	202: "202 Accepted",
	204: "204 No content",
	400: "400 Bad request",
	401: "401 Unauthorized",
	403: "403 Forbidden",
	404: "404 Not found",
	409: "409 Conflict",
	422: "422 Unprocessable",
	429: "429 Too many requests",
	500: "500 Server error",
	503: "503 Unavailable",
};

const statusOptions = (codes: number[]) => codes.map((code) => ({ id: String(code), label: statusNames[code] ?? String(code) }));

const methodChoices = [
	{ id: "any", label: "Any method", methods: [...httpMethods] },
	{ id: "post", label: "POST only", methods: ["POST"] },
	{ id: "post_put", label: "POST and PUT", methods: ["POST", "PUT"] },
];

const delays = [60000, 300000, 1800000, 3600000];

const respondChoices = [
	{ id: "immediately", label: "Right away" },
	{ id: "node", label: "With a Respond node" },
];

const contentTypeOf = (body: string) => (/^\s*[[{]/.test(body) ? "application/json" : "text/plain");

type NodeSetupProps = {
	node: FlowNode;
	env: FlowEnv;
	onPage: (page: SetupPage) => void;
	onAddField?: (path: string) => void;
};

/** The settings of a node, in the dialog's middle column. Every change is saved as it is made. */
export function NodeSetup(props: NodeSetupProps) {
	return (
		<div className={cn("flex flex-col gap-5", props.node.type === "code" && "h-full")}>
			<NodeFields {...props} />
		</div>
	);
}

function NodeFields({ node, env, onPage, onAddField }: NodeSetupProps) {
	const scope = env.run?.runs[node.id]?.scope ?? null;
	const readOnly = env.readOnly;

	const set = <T extends FlowNode>(update: (current: T) => T) => env.update(node.id, (current) => update(current as T));

	switch (node.type) {
		case "webhook":
			return <WebhookSetup node={node} env={env} />;

		case "verify": {
			const headers = env.request?.payload?.headers ?? {};
			const detected: VerifyProvider | undefined = "stripe-signature" in headers ? "stripe" : "twitch-eventsub-message-signature" in headers ? "twitch" : "x-hub-signature-256" in headers ? "github" : undefined;
			const secrets = env.resources.secrets ?? [];
			const canCreate = !readOnly && env.can.secrets;

			return (
				<>
					<Field>
						<Choice
							label='Provider'
							placeholder='Choose a provider'
							isDisabled={readOnly}
							value={node.provider ?? null}
							onChange={(provider) => set<FlowNodeOf<"verify">>((current) => ({ ...current, provider: provider as VerifyProvider, header: provider === "hmac" ? (current.header ?? "x-signature") : undefined }))}
							options={(Object.keys(verifyProviderNames) as VerifyProvider[]).map((id) => ({ id, label: verifyProviderNames[id], description: id === detected ? "Found in your request" : undefined }))}
						/>
						{detected && node.provider !== detected && (
							<p className='text-muted mt-1.5 flex items-center gap-1 text-xs'>
								Your request has a {verifyProviderNames[detected]} signature.
								{!readOnly && (
									<Button size='sm' variant='ghost' className='text-accent h-6 min-w-0 rounded-md px-1.5 text-xs' onPress={() => set<FlowNodeOf<"verify">>((current) => ({ ...current, provider: detected, header: undefined }))}>
										Use {verifyProviderNames[detected]}
									</Button>
								)}
							</p>
						)}
					</Field>
					{node.provider === "hmac" && (
						<Field>
							<TextField value={node.header ?? ""} onChange={(header) => set<FlowNodeOf<"verify">>((current) => ({ ...current, header }))} isReadOnly={readOnly} className='gap-1.5'>
								<Label>Signature header</Label>
								<PlainInput mono placeholder='x-signature' />
								<Description>The header with the hexadecimal SHA-256 signature of the body.</Description>
							</TextField>
						</Field>
					)}
					{node.provider && (
						<Field>
							<FieldLabel>Signing secret</FieldLabel>
							{secrets.length ? (
								<Choice label='Signing secret' hideLabel value={node.secret || null} placeholder='Choose a signing secret' options={secrets.map((name) => ({ id: name, label: name, icon: <IconKey size={16} aria-hidden='true' className='text-muted shrink-0' /> }))} isDisabled={readOnly} onChange={(secret) => set<FlowNodeOf<"verify">>((current) => ({ ...current, secret }))} create={canCreate ? { label: "New signing secret…", onCreate: () => onPage({ kind: "secret" }) } : undefined} />
							) : (
								<>
									<CreateButton icon={<IconKey size={16} aria-hidden='true' className='text-muted shrink-0' />} isDisabled={!canCreate} onPress={() => onPage({ kind: "secret" })}>
										Add signing secret…
									</CreateButton>
									{!env.can.secrets && <Hint>Ask someone who manages this project&apos;s secrets to add one.</Hint>}
								</>
							)}
							{node.secret && !secrets.includes(node.secret) && env.resources.secrets && <Hint tone='warning'>There is no secret named {node.secret} in this project.</Hint>}
						</Field>
					)}
				</>
			);
		}

		case "condition": {
			const unary = node.operator === "exists" || node.operator === "not_exists";
			const run = env.run?.runs[node.id];
			const verdict = run && run.port && !needOf(node, env.resources) ? `, so ${run.port === "yes" ? "Yes" : "No"}` : undefined;
			// A value that reads nothing from the request goes the same way every time, so the node doesn't count as set up.
			const fixedValue = Boolean(node.value.trim()) && templatePaths(node.value).length === 0;

			return (
				<Field>
					<FieldLabel>Continue with Yes when</FieldLabel>
					<div className='flex flex-col gap-1.5'>
						<TemplateField name='value' label='Value' placeholder='Value from the request' value={node.value} scope={scope} readOnly={readOnly} onChange={(value) => set<FlowNodeOf<"condition">>((current) => ({ ...current, value }))} />
						<Choice label='Comparison' hideLabel value={node.operator} options={Object.entries(conditionOperatorNames).map(([id, label]) => ({ id, label }))} isDisabled={readOnly} className='w-fit min-w-40' onChange={(operator) => set<FlowNodeOf<"condition">>((current) => ({ ...current, operator: operator as ConditionOperator }))} />
						{!unary && <TemplateField name='compare' label='Compare with' placeholder='Compare with' value={node.compare ?? ""} scope={scope} readOnly={readOnly} onChange={(compare) => set<FlowNodeOf<"condition">>((current) => ({ ...current, compare }))} />}
					</div>
					{fixedValue && (
						<Hint tone='warning'>
							Use a value from the request, like <Code>{"{{ body.type }}"}</Code>. A fixed value would take the same path every time.
						</Hint>
					)}
					{/* Only a value with an expression is set up, so the verdict always has one to preview. */}
					{verdict && <Preview template={node.value} scope={scope} suffix={verdict} />}
				</Field>
			);
		}

		case "set":
			return <SetFields node={node} env={env} onAddField={onAddField} />;

		case "code":
			return <CodeSetup node={node} env={env} onPage={onPage} />;

		case "respond": {
			const background = env.flow.edges.some((edge) => edge.from === node.id);

			return (
				<>
					<StatusField status={node.response.status} codes={[200, 201, 202, 204, 400, 401, 403, 404, 409, 422, 429, 500, 503]} scope={scope} readOnly={readOnly} onChange={(status) => set<FlowNodeOf<"respond">>((current) => ({ ...current, response: { ...current.response, status, body: status === 204 ? "" : current.response.body } }))} />
					{node.response.status !== 204 && (
						<Field>
							<FieldLabel optional>Body</FieldLabel>
							<TemplateField name='body' label='Body' multiline value={node.response.body} scope={scope} readOnly={readOnly} onChange={(body) => set<FlowNodeOf<"respond">>((current) => ({ ...current, response: { ...current.response, body, contentType: contentTypeOf(body) } }))} />
							<Preview template={node.response.body} scope={scope} />
						</Field>
					)}
					<Field>
						<Switch isSelected={node.store} isDisabled={readOnly || (node.store && background)} onChange={(store) => set<FlowNodeOf<"respond">>((current) => ({ ...current, store }))}>
							<Switch.Content className='items-start'>
								<Switch.Control className='mt-0.5'>
									<Switch.Thumb />
								</Switch.Control>
								<span className='flex flex-col'>
									<Label>Save the event and continue</Label>
									{node.store && background && <span className='text-muted text-xs'>Nodes in the background need it.</span>}
								</span>
							</Switch.Content>
						</Switch>
					</Field>
				</>
			);
		}

		case "message":
			return (
				<>
					<ConnectionField node={node} env={env} onPage={onPage} />
					<Field>
						<FieldLabel>Message</FieldLabel>
						<TemplateField name='text' label='Message' multiline placeholder='New payment from…' value={node.text} scope={scope} readOnly={readOnly} onChange={(text) => set<FlowNodeOf<"message">>((current) => ({ ...current, text }))} />
						<Preview template={node.text} scope={scope} />
					</Field>
				</>
			);

		case "send":
			return (
				<>
					<DestinationField env={env} onPage={onPage} />
					<Field>
						<Choice
							label='What to send'
							isDisabled={readOnly}
							value={node.body}
							onChange={(body) => set<FlowNodeOf<"send">>((current) => ({ ...current, body: body as "event" | "template", template: body === "template" ? (current.template ?? "") : current.template }))}
							options={[
								{ id: "event", label: "The request as received" },
								{ id: "template", label: "A new body" },
							]}
						/>
					</Field>
					{node.body === "template" && (
						<Field>
							<FieldLabel>Body</FieldLabel>
							<TemplateField name='template' label='Body' multiline placeholder='{ "email": … }' value={node.template ?? ""} scope={scope} readOnly={readOnly} onChange={(template) => set<FlowNodeOf<"send">>((current) => ({ ...current, template, contentType: contentTypeOf(template) }))} />
							<Preview template={node.template ?? ""} scope={scope} />
						</Field>
					)}
				</>
			);

		case "retry":
			return (
				<>
					<Field>
						<Choice label='Try again after' value={String(node.delayMs ?? 300000)} options={delays.map((ms) => ({ id: String(ms), label: formatDelay(ms) }))} isDisabled={readOnly} onChange={(ms) => set<FlowNodeOf<"retry">>((current) => ({ ...current, delayMs: Number(ms) }))} />
					</Field>
					<ReasonField value={node.reason} readOnly={readOnly} onChange={(reason) => set<FlowNodeOf<"retry">>((current) => ({ ...current, reason }))} />
				</>
			);

		case "drop":
			return (
				<>
					<Field>
						<Switch isSelected={node.deleteEvent === true} isDisabled={readOnly} onChange={(deleteEvent) => set<FlowNodeOf<"drop">>((current) => ({ ...current, deleteEvent: deleteEvent || undefined }))}>
							<Switch.Content className='items-start'>
								<Switch.Control className='mt-0.5'>
									<Switch.Thumb />
								</Switch.Control>
								<span className='flex flex-col'>
									<Label>Delete the event</Label>
									<span className='text-muted text-xs'>It disappears from your events and can&apos;t be replayed.</span>
								</span>
							</Switch.Content>
						</Switch>
					</Field>
					{!node.deleteEvent && <ReasonField value={node.reason} readOnly={readOnly} onChange={(reason) => set<FlowNodeOf<"drop">>((current) => ({ ...current, reason }))} />}
				</>
			);

		default:
			return <p className='text-muted text-sm'>Code written before this route was a flow. It runs as it is.</p>;
	}
}

function WebhookSetup({ node, env }: { node: FlowNodeOf<"webhook">; env: FlowEnv }) {
	const readOnly = env.readOnly;
	const choice = methodChoices.find((item) => item.methods.length === node.methods.length && item.methods.every((method) => node.methods.includes(method as never)));

	const [methodsShown, setMethodsShown] = useState(false);

	const showMethods = methodsShown || choice?.id !== "any";
	const answer = webhookAnswer(node);
	const scope = env.run?.runs[node.id]?.scope ?? null;

	const set = (update: (current: FlowNodeOf<"webhook">) => FlowNodeOf<"webhook">) => env.update(node.id, (current) => update(current as FlowNodeOf<"webhook">));

	const setAnswer = (change: Partial<FlowResponse>) => set((current) => ({ ...current, response: { ...webhookAnswer(current), ...change } }));

	return (
		<>
			<Field>
				<FieldLabel>Address</FieldLabel>
				<div className='bg-default flex h-9 min-w-0 items-center gap-2 rounded-xl px-3'>
					<span className='bg-surface-tertiary shrink-0 rounded-sm px-1 font-mono text-[11px] font-medium'>{choice?.id === "any" ? "ANY" : node.methods.join(" ")}</span>
					<CopyableValue value={env.address} label='Address' />
				</div>
			</Field>
			<Field>
				<FieldLabel>Try it from your terminal</FieldLabel>
				<CodeBlock code={curlFor(env.address)} language='shellscript' />
			</Field>
			<Field>
				<Choice label='Respond' value={node.respond ?? "node"} options={respondChoices} isDisabled={readOnly} onChange={(respond) => set((current) => ({ ...current, respond: respond as "immediately" | "node" }))} />
			</Field>
			{node.respond === "immediately" && (
				<>
					<StatusField status={answer.status} codes={[200, 201, 202, 204]} scope={scope} readOnly={readOnly} onChange={(status) => setAnswer({ status, body: status === 204 ? "" : answer.body })} />
					{answer.status !== 204 && (
						<Field>
							<FieldLabel optional>Body</FieldLabel>
							<TemplateField name='body' label='Body' multiline value={answer.body} scope={scope} readOnly={readOnly} onChange={(body) => setAnswer({ body, contentType: contentTypeOf(body) })} />
							<Preview template={answer.body} scope={scope} />
						</Field>
					)}
				</>
			)}
			{showMethods && (
				<Field>
					<FieldLabel
						extra={
							!readOnly &&
							choice?.id === "any" && (
								<Tooltip delay={400}>
									<Button isIconOnly size='sm' variant='ghost' aria-label='Remove Accepted methods' className='text-muted size-6 min-w-0' onPress={() => setMethodsShown(false)}>
										<IconX size={14} aria-hidden='true' />
									</Button>
									<Tooltip.Content>Remove</Tooltip.Content>
								</Tooltip>
							)
						}
					>
						Accepted methods
					</FieldLabel>
					<Choice label='Accepted methods' hideLabel value={choice?.id ?? "now"} options={choice ? methodChoices : [{ id: "now", label: node.methods.join(", ") }, ...methodChoices]} isDisabled={readOnly} onChange={(id) => set((current) => ({ ...current, methods: (methodChoices.find((item) => item.id === id)?.methods ?? current.methods) as FlowNodeOf<"webhook">["methods"] }))} />
				</Field>
			)}
			{!readOnly && (
				<div className='border-border flex items-center gap-2 border-t pt-4'>
					<span className='text-muted flex-1 text-xs font-medium tracking-wide uppercase'>Options</span>
					{showMethods ? (
						<span className='text-muted text-xs'>All options are added</span>
					) : (
						<Dropdown>
							<Button size='sm' variant='ghost' className='h-7 rounded-md px-2 text-xs'>
								<IconPlus size={14} aria-hidden='true' />
								Add option
							</Button>
							<Dropdown.Popover placement='bottom end' className='min-w-56'>
								<Dropdown.Menu aria-label='Add option' onAction={() => setMethodsShown(true)}>
									<Dropdown.Item id='methods' textValue='Accepted methods'>
										<Label>Accepted methods</Label>
									</Dropdown.Item>
								</Dropdown.Menu>
							</Dropdown.Popover>
						</Dropdown>
					)}
				</div>
			)}
		</>
	);
}

const nameProblem = (name: string, names: string[]) => (!name.trim() ? "Give this field a name." : /\s/.test(name) ? "Use a name without spaces." : names.filter((item) => item === name).length > 1 ? `Another field is already called ${name}.` : null);

function SetFields({ node, env, onAddField }: { node: FlowNodeOf<"set">; env: FlowEnv; onAddField?: (path: string) => void }) {
	const registry = use(FieldRegistry);
	const scope = env.run?.runs[node.id]?.scope ?? null;
	const readOnly = env.readOnly;
	const names = node.fields.map((field) => field.name);
	const full = node.fields.length >= 20;

	const [over, setOver] = useState(false);

	const set = (update: (current: FlowNodeOf<"set">) => FlowNodeOf<"set">) => env.update(node.id, (current) => update(current as FlowNodeOf<"set">));

	const add = () => set((current) => ({ ...current, fields: [...current.fields, { name: "", value: "" }] }));

	const dropProps = {
		onDragOver: (event: React.DragEvent) => {
			if (readOnly || full || !event.dataTransfer.types.includes(valueDragType)) return;
			event.preventDefault();
			event.dataTransfer.dropEffect = "copy";
			setOver(true);
		},
		onDragLeave: () => setOver(false),
		onDrop: (event: React.DragEvent) => {
			setOver(false);
			const path = event.dataTransfer.getData(valueDragType);
			if (!path || readOnly || full) return;
			event.preventDefault();
			onAddField?.(path);
		},
	};

	const dropping = Boolean(registry?.dragging) && !readOnly && !full;

	return (
		<Field>
			<FieldLabel>Fields</FieldLabel>
			{node.fields.length > 0 && (
				<div className='flex flex-col gap-2'>
					{node.fields.map((field, index) => {
						const problem = field.name || field.value ? nameProblem(field.name, names) : null;

						return (
							<div key={index} className='group/row border-border bg-surface-secondary/40 flex flex-col gap-1.5 rounded-xl border p-2'>
								<div className='flex items-center gap-1'>
									<TextField aria-label='Field name' value={field.name} isReadOnly={readOnly} isInvalid={Boolean(problem)} className='min-w-0 flex-1' onChange={(name) => set((current) => ({ ...current, fields: current.fields.map((item, at) => (at === index ? { ...item, name } : item)) }))}>
										<PlainInput mono placeholder='name' />
									</TextField>
									{!readOnly && (
										<Tooltip delay={400}>
											<Button isIconOnly variant='ghost' size='sm' aria-label={`Remove ${field.name || "field"}`} className='text-muted size-7 min-w-0 transition-opacity duration-100 group-focus-within/row:opacity-100 group-hover/row:opacity-100 motion-reduce:transition-none [@media(hover:hover)]:opacity-0' onPress={() => set((current) => ({ ...current, fields: current.fields.filter((_, at) => at !== index) }))}>
												<IconX size={14} aria-hidden='true' />
											</Button>
											<Tooltip.Content>Remove {field.name || "field"}</Tooltip.Content>
										</Tooltip>
									)}
								</div>
								<TemplateField name={`value${index}`} label={`Value of ${field.name || "field"}`} placeholder='Value' value={field.value} scope={scope} readOnly={readOnly} onChange={(value) => set((current) => ({ ...current, fields: current.fields.map((item, at) => (at === index ? { ...item, value } : item)) }))} />
								{problem && <p className='text-danger text-xs'>{problem}</p>}
							</div>
						);
					})}
				</div>
			)}
			{!readOnly &&
				(node.fields.length === 0 ? (
					<div {...dropProps} className={cn("border-border flex min-h-32 flex-col items-center justify-center gap-1 rounded-xl border border-dashed px-3 text-center text-sm", dropping && "border-accent", over && "border-success bg-success-soft border-solid")}>
						<span className='text-muted'>{over ? "Drop here to add the field" : "Drag a value from Input"}</span>
						<span className='text-muted text-xs'>or</span>
						<Button size='sm' variant='ghost' className='text-accent' onPress={add}>
							Add field
						</Button>
					</div>
				) : (
					<div {...dropProps} className={cn("mt-1.5 flex min-h-8 items-center rounded-lg", dropping && "outline-accent outline-[1.5px] outline-offset-2 outline-dashed", over && "bg-success-soft outline-success outline-solid")}>
						{full ? (
							<span className='text-muted px-1.5 text-xs'>20 fields at most</span>
						) : (
							<Button size='sm' variant='ghost' className='h-7 rounded-md px-1.5 text-xs' onPress={add}>
								<IconPlus size={14} aria-hidden='true' />
								{over ? "Drop to add the field" : "Add field"}
							</Button>
						)}
					</div>
				))}
		</Field>
	);
}

const curlFor = (address: string) => `curl -X POST '${address}' \\\n  -H 'content-type: application/json' \\\n  -d '{"hello":"world"}'`;

function ReasonField({ value, readOnly, onChange }: { value: string; readOnly: boolean; onChange: (value: string) => void }) {
	return (
		<Field>
			<TextField value={value} onChange={onChange} isReadOnly={readOnly} maxLength={200} className='gap-1.5'>
				<Label>
					Reason <span className='text-muted ms-1 text-xs font-normal'>Optional</span>
				</Label>
				<PlainInput />
				{value.length >= 180 && (
					<Description>
						<span className='tabular-nums'>{value.length}/200</span>
					</Description>
				)}
			</TextField>
		</Field>
	);
}

const Code = ({ children }: { children: ReactNode }) => <code className='bg-default text-foreground rounded px-1 font-mono text-[11px]'>{children}</code>;

function CodeSetup({ node, env, onPage }: { node: FlowNodeOf<"code">; env: FlowEnv; onPage: (page: SetupPage) => void }) {
	const background = inBackground(env.flow, node.id);
	const run = env.run?.runs[node.id];
	const broke = run?.state === "broke" && !env.codeStale(node);
	const need = needOf(node, env.resources);
	const missing = need?.startsWith("Add the secret ") ? need.slice("Add the secret ".length) : null;

	return (
		<div className='flex h-full min-h-80 flex-col'>
			{missing && (
				<p className='text-warning mb-2 flex min-h-7 items-center gap-1.5 text-xs'>
					<IconAlertTriangle size={14} aria-hidden='true' className='shrink-0' />
					<span className='min-w-0 flex-1'>
						The code reads <Code>secrets.{missing}</Code>, which isn&apos;t set.
					</span>
					{!env.readOnly && env.can.secrets && <LabelAction onPress={() => onPage({ kind: "secret", name: missing })}>Add secret</LabelAction>}
				</p>
			)}
			<div className='min-h-0 flex-1'>
				<CodeEditor
					label='Code'
					value={node.body}
					readOnly={env.readOnly}
					stage={background ? "processing_code" : "ingress_code"}
					fill
					diagnostics={
						broke && run?.line
							? [
									{
										sourceId: "code",
										line: run.line,
										column: 1,
										severity: "error",
										code: "runtime",
										message: run.why ?? "",
									},
								]
							: []
					}
					onChange={(body) => env.update(node.id, (current) => ({ ...current, body }) as FlowNode)}
				/>
			</div>
			<p className='text-muted mt-2 text-xs leading-5'>
				You can use <Code>body</Code>, <Code>headers</Code>, {background ? <Code>metadata</Code> : <Code>method</Code>}, <Code>data</Code> and <Code>secrets</Code>. Return the fields to add.
			</p>
		</div>
	);
}

function ConnectionField({ node, env, onPage }: { node: FlowNodeOf<"message">; env: FlowEnv; onPage: (page: SetupPage) => void }) {
	const name = messageChannelNames[node.channel];
	const own = env.connections.filter((item) => item.preset === node.channel);
	const current = own.find((item) => item.id === node.connection);
	const removed = Boolean(node.connection) && !current && env.resources.connections !== null;
	const canCreate = !env.readOnly && env.can.connections;
	const icon = <NodeIcon node={node} size={16} connected={false} className='shrink-0' />;

	if (!own.length)
		return (
			<Field>
				<FieldLabel>Connection</FieldLabel>
				<CreateButton icon={icon} isDisabled={!canCreate} onPress={() => onPage({ kind: "connect", channel: node.channel })}>
					Connect {name}…
				</CreateButton>
				<Hint>{env.can.connections ? "Not connected. Nothing is sent." : "Ask someone who manages notifications in this project to connect it."}</Hint>
			</Field>
		);

	return (
		<Field>
			<FieldLabel extra={!env.readOnly && env.can.connections && current?.canManage && <LabelAction onPress={() => onPage({ kind: "replace" })}>Replace URL</LabelAction>}>Connection</FieldLabel>
			<Choice
				label='Connection'
				hideLabel
				value={current?.id ?? null}
				placeholder='Choose a connection'
				options={own.map((item) => ({
					id: item.id,
					label: item.name,
					description: item.host ?? undefined,
					icon,
				}))}
				isDisabled={env.readOnly}
				onChange={(connection) => env.update(node.id, (item) => ({ ...item, connection }) as FlowNode)}
				create={canCreate ? { label: `New ${name} connection…`, onCreate: () => onPage({ kind: "connect", channel: node.channel }) } : undefined}
			/>
			{removed && <Hint tone='danger'>This connection was removed. Choose another one.</Hint>}
		</Field>
	);
}

function DestinationField({ env, onPage }: { env: FlowEnv; onPage: (page: SetupPage) => void }) {
	const [busy, setBusy] = useState(false);

	const destination = env.destination;
	const canCreate = !env.readOnly && env.can.destinations;

	const choose = async (id: string) => {
		setBusy(true);
		try {
			await env.chooseDestination(id);
		} catch (cause) {
			notify.failed("Couldn't change the destination", { description: failure(cause) });
		} finally {
			setBusy(false);
		}
	};

	if (!destination && !env.destinations.length)
		return (
			<Field>
				<FieldLabel>Destination</FieldLabel>
				<CreateButton isDisabled={!canCreate} onPress={() => onPage({ kind: "destination" })}>
					Connect your app…
				</CreateButton>
				<Hint>Not connected. Nothing is delivered.</Hint>
			</Field>
		);

	const urls = destination ? destination.targets.map((target) => target.deliveryUrl ?? target.name) : [];

	return (
		<Field>
			<FieldLabel>Destination</FieldLabel>
			<Choice
				label='Destination'
				hideLabel
				value={destination?.id ?? null}
				placeholder='Choose a destination'
				options={env.destinations.map((item) => ({ id: item.id, label: item.name, description: item.targets.length ? `${pluralize(item.targets.length, "app")} · ${hostOf(item.targets[0].deliveryUrl ?? item.targets[0].name)}` : "No app yet" }))}
				isDisabled={env.readOnly || busy || !env.can.destinations}
				onChange={(id) => void choose(id)}
				create={canCreate ? { label: "Connect another app…", onCreate: () => onPage({ kind: "destination" }) } : undefined}
			/>
			{destination && !urls.length && <Hint tone='warning'>No app in this destination yet.</Hint>}
		</Field>
	);
}

const hostOf = (url: string) => {
	try {
		return new URL(url).host;
	} catch {
		return url;
	}
};

const chatHints: Record<MessageChannel, { prefix: string; where: string }> = {
	discord: { prefix: "https://discord.com/api/webhooks/", where: "In Discord: Edit channel, Integrations, Webhooks, Copy webhook URL." },
	slack: { prefix: "https://hooks.slack.com/services/", where: "In Slack: your app, Incoming Webhooks, Copy webhook URL." },
	teams: { prefix: "https://", where: "In Teams: channel, Workflows, post to a channel when a webhook request is received." },
};

const secretName = /^[A-Za-z_][A-Za-z0-9_]*$/;

function freeName(base: string, taken: string[]) {
	if (!taken.includes(base)) return base;
	for (let index = 2; ; index++) if (!taken.includes(`${base}_${index}`)) return `${base}_${index}`;
}

type PageProps = {
	node: FlowNode;
	page: SetupPage;
	env: FlowEnv;
	onDone: () => void;
};

/** A page inside the Setup column that creates what the node points to: a connection, a secret or the app. */
export function SetupPageForm({ node, page, env, onDone }: PageProps) {
	const provider = node.type === "verify" ? node.provider : undefined;
	const channel = page.kind === "connect" ? page.channel : node.type === "message" ? node.channel : "discord";
	const current = node.type === "message" ? env.connections.find((item) => item.id === node.connection) : undefined;

	const [url, setUrl] = useState("");
	const [name, setName] = useState(() =>
		page.kind === "secret"
			? (page.name ?? freeName(`${(provider ?? "webhook").toUpperCase()}_SIGNING_SECRET`, env.resources.secrets ?? []))
			: page.kind === "destination"
				? "My app"
				: page.kind === "replace"
					? (current?.name ?? "")
					: freeName(
							messageChannelNames[channel],
							env.connections.map((item) => item.name),
						).replace(/_(\d+)$/, " $1"),
	);
	const [error, setError] = useState<{ field: "url" | "name"; message: string } | null>(null);
	const [busy, setBusy] = useState(false);

	const stripe = page.kind === "secret" && !page.name && provider === "stripe";
	const checks = page.kind === "connect" || page.kind === "replace";

	async function save() {
		const value = url.trim();
		setError(null);
		if (page.kind === "secret") {
			if (!secretName.test(name)) return setError({ field: "name", message: "Use letters, digits and underscores, starting with a letter." });
			if (stripe ? !/^whsec_\S{4,}$/.test(value) : value.length < 8) return setError({ field: "url", message: stripe ? "Paste a Stripe signing secret, starting with whsec_" : "Paste a secret with at least 8 characters." });
		} else if (page.kind === "destination") {
			if (!/^https?:\/\/\S+$/.test(value)) return setError({ field: "url", message: "Enter an address that starts with https://" });
		} else {
			const problem = alertUrlProblem(channel, value);
			if (problem) return setError({ field: "url", message: problem });
		}

		setBusy(true);
		try {
			if (page.kind === "secret") {
				await api("/secrets", {
					method: "POST",
					json: {
						scope: { type: "project", id: env.projectId },
						name,
						value,
						note: node.type === "verify" ? `Signing secret for ${provider ? verifyProviderNames[provider] : "the webhook"}` : undefined,
					},
				});
				if (node.type === "verify") env.update(node.id, (item) => ({ ...item, secret: name }) as FlowNode);
				await env.reloadResources();
				notify.done(`${name} saved`, { description: "Only flows of this project can read it. Its value isn't shown again." });
			} else if (page.kind === "destination") {
				await env.connectApp(name.trim() || "My app", value);
			} else {
				const check = await api<{ state: "ok" | "unchecked" | "failed"; name: string | null; message: string | null }>(`/projects/${env.projectId}/alert-channels/check`, { method: "POST", json: { preset: channel, url: value } });
				if (check.state === "failed") return setError({ field: "url", message: check.message ?? `${messageChannelNames[channel]} doesn't know this webhook. Copy the URL again.` });
				if (page.kind === "replace" && current) {
					await api(`/alert-channels/${current.id}`, { method: "PATCH", json: { url: value, ...(name.trim() && name.trim() !== current.name ? { name: name.trim() } : {}) } });
				} else {
					const created = await api<{ id: string }>(`/projects/${env.projectId}/alert-channels`, { method: "POST", json: { preset: channel, name: name.trim() || check.name || messageChannelNames[channel], url: value } });
					env.update(node.id, (item) => ({ ...item, connection: created.id }) as FlowNode);
				}

				await env.reloadResources();
				// Say what was proven: Discord answers who the webhook is; Slack and Teams can only be tried by posting.
				const service = messageChannelNames[channel];
				if (check.state === "ok") notify.done(`Checked with ${service}`, { description: check.name ? `It posts as ${check.name}.` : "The webhook exists." });
				else notify.done(`${service} saved`, { description: `${service} can't be checked without posting. Send test message posts once to see it arrive.` });
			}

			onDone();
		} catch (cause) {
			setError({ field: "url", message: failure(cause) });
		} finally {
			setBusy(false);
		}
	}

	const urlLabel = page.kind === "secret" ? (stripe ? "2. Paste its signing secret" : "Value") : page.kind === "destination" ? "Address of your app" : "Webhook URL";
	const urlHint = page.kind === "secret" ? (stripe ? "In Stripe: Developers, Webhooks, your endpoint, Signing secret." : page.name ? "The code reads it as secrets." + page.name + "." : "The secret both sides share.") : page.kind === "destination" ? "Events are delivered here with a POST request." : chatHints[channel].where;
	const nameHint = page.kind === "secret" ? "Flows read the secret by this name." : page.kind === "destination" ? undefined : "Only you see this. Name it after the channel.";
	const submit = page.kind === "secret" ? "Add secret" : page.kind === "destination" ? "Connect app" : page.kind === "replace" ? "Replace URL" : `Connect ${messageChannelNames[channel]}`;

	return (
		<form
			className='flex flex-col gap-5'
			noValidate
			onSubmit={(event) => {
				event.preventDefault();
				void save();
			}}
		>
			{page.kind === "replace" && <p className='text-muted text-sm'>The new URL applies right away, also to other routes that post to {current?.name}.</p>}
			{stripe && (
				<Field>
					<FieldLabel>1. In Stripe, add an endpoint with this address</FieldLabel>
					<CopyableValue value={env.address} label='Address' />
				</Field>
			)}
			<TextField
				value={url}
				onChange={(next) => {
					setUrl(next);
					setError((current) => (current?.field === "url" ? null : current));
				}}
				isInvalid={error?.field === "url"}
				autoFocus
				className='gap-1.5'
			>
				<Label>{urlLabel}</Label>
				<PlainInput mono type={page.kind === "secret" ? "password" : "url"} autoComplete='off' spellCheck={false} placeholder={page.kind === "secret" ? (stripe ? "whsec_" : "") : page.kind === "destination" ? "https://" : chatHints[channel].prefix} />
				<Description>{urlHint}</Description>
				<FieldError>{error?.field === "url" ? error.message : undefined}</FieldError>
			</TextField>
			<TextField
				value={name}
				onChange={(next) => {
					setName(next);
					setError((current) => (current?.field === "name" ? null : current));
				}}
				isInvalid={error?.field === "name"}
				isReadOnly={page.kind === "secret" && Boolean(page.name)}
				className='gap-1.5'
			>
				<Label>Name</Label>
				<PlainInput mono={page.kind === "secret"} autoComplete='off' spellCheck={false} />
				{nameHint && <Description>{nameHint}</Description>}
				<FieldError>{error?.field === "name" ? error.message : undefined}</FieldError>
			</TextField>
			<div className='flex items-center justify-end gap-2'>
				<Button variant='ghost' onPress={onDone} isDisabled={busy}>
					Cancel
				</Button>
				<Button type='submit' isPending={busy}>
					{busy ? (checks ? `Checking with ${messageChannelNames[channel]}` : "Saving") : submit}
				</Button>
			</div>
		</form>
	);
}
