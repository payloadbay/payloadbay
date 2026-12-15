"use client";

import { useEffect, useRef, useState } from "react";
import { Alert, Button, Card, Chip, ComboBox, Label, ListBox, ScrollShadow, Select, Switch, TextField, Tooltip } from "@heroui/react";
import { PlainInput } from "@components/ui/plain-input";
import { IconCircleCheck, IconCircleX, IconDeviceFloppy, IconPlayerPlay, IconPlus, IconSend, IconTrash } from "@tabler/icons-react";
import Link from "next/link";
import { exampleAssertionSource, type SavedScriptTestDefinition } from "@contracts/script-test";
import { unpackWire } from "@contracts/wire";
import { CodeEditor } from "@components/code-editor";
import { HttpRequestEditor, bodyContentTypes, validateHttpBody, type BodyFormat } from "@components/http-request-editor";
import { ConfirmDialog } from "@components/ui/confirm-dialog";
import { Page } from "@components/ui/page-header";
import { RowMenu } from "@components/ui/row-menu";
import { ProblemAlert } from "@components/ui/problem-alert";
import { api, ApiFailure } from "@lib/api-client";
import type { CompilationDiagnostic } from "@contracts/compilation";
import { notify } from "@lib/feedback";
import { formatElapsed, formatTime, pluralize } from "@lib/format";
import { formatJsonResult } from "@lib/format-json-result";
import { formatScript } from "@lib/script-document";
import { parseFlow, nodeTitle } from "@contracts/flow";
import { compileFlow } from "@sdk/flow/compiler";
import { attributeDiagnostics, diagnosticPlace, isTraceLog, nodeById, traceFromLogs, type FlowTraceStep } from "@components/flow/flow-model";
import { RestrictedSection } from "./restricted-section";
import { scriptsOffCodes, scriptsOffDocs, scriptsOffMessage } from "./route-publications";
import { stageNames, type RouteWorkspace, type Stage } from "./route-types";

/** The sample request shared by Playground and Flow test. */
export type SampleRequest = { body: string; method: string; format: BodyFormat };

export const defaultSampleRequest: SampleRequest = {
	body: JSON.stringify({ type: "purchase.completed", data: { orderId: "demo-001", amount: 4900, currency: "EUR" } }, null, 2),
	method: "POST",
	format: "json",
};

type SavedTest = {
	id: string;
	name: string;
	version: number;
	definition: SavedScriptTestDefinition;
};

type ScriptTestResult = {
	mode: string;
	middlewareCount: number;
	checks: {
		name: string;
		passed: boolean;
		expected?: string | number;
		actual?: unknown;
	}[];
	decision: { kind: string; [key: string]: unknown };
	logs: { level: string; message: string; data?: unknown }[];
	durationMs: number;
};

const decisions: Record<Stage, string[]> = { ingress: ["accept", "reject", "respondOnly"], processing: ["complete", "retry", "fail"] };

const statusSuggestions = [200, 201, 202, 204, 301, 302, 400, 401, 403, 404, 409, 422, 429, 500, 502, 503];

const decisionColors: Record<string, "success" | "warning" | "danger"> = {
	accept: "success",
	complete: "success",
	respondOnly: "success",
	retry: "warning",
	reject: "danger",
	fail: "danger",
};

const levelColors: Record<string, "default" | "accent" | "warning" | "danger"> = {
	debug: "default",
	info: "accent",
	warn: "warning",
	error: "danger",
};

type RouteScriptTestProps = {
	workspace: RouteWorkspace;
	request: SampleRequest;
	onRequestChange: (update: Partial<SampleRequest>) => void;
	/** Reports unsaved test edits so the page can guard navigation. */
	onDirtyChange: (dirty: boolean) => void;
	/** Runs `action` now, or after the user agrees to drop unsaved edits. */
	confirmDiscard: (action: () => void) => void;
	/** Reports the steps the last run passed, so the Flow canvas can show the path. */
	onTrace?: (trace: FlowTraceStep[] | undefined) => void;
};

export function RouteScriptTest({ workspace, request, onRequestChange, onDirtyChange, confirmDiscard, onTrace }: RouteScriptTestProps) {
	const { drafts, endpointId, can, flow } = workspace;

	const [stage, setStage] = useState<Stage>("ingress");
	const [includeMiddleware, setIncludeMiddleware] = useState(true);
	const [headers, setHeaders] = useState("{}");
	const [secrets, setSecrets] = useState("{}");
	const [expectedDecision, setExpectedDecision] = useState("");
	const [statusInput, setStatusInput] = useState("");
	const [expectedBody, setExpectedBody] = useState("");
	const [assertionSource, setAssertionSource] = useState("");
	const [showAssertions, setShowAssertions] = useState(false);
	const [savedTests, setSavedTests] = useState<SavedTest[]>([]);
	const [selectedTest, setSelectedTest] = useState<SavedTest | null>(null);
	const [testName, setTestName] = useState("");
	const [nameError, setNameError] = useState("");
	const [statusError, setStatusError] = useState("");
	const [dirty, setDirtyState] = useState(false);
	const [saving, setSaving] = useState(false);
	const [running, setRunning] = useState(false);
	const [deleting, setDeleting] = useState(false);
	const [result, setResult] = useState<ScriptTestResult | null>(null);
	const [ranAt, setRanAt] = useState<Date | null>(null);
	const [logLevel, setLogLevel] = useState("all");
	const [logSearch, setLogSearch] = useState("");
	const [runError, setRunError] = useState<{ message: string; retry: boolean; diagnostics: CompilationDiagnostic[] } | null>(null);

	const resultCard = useRef<HTMLDivElement>(null);

	const expectedStatus = /^[1-5]\d{2}$/.test(statusInput) ? Number(statusInput) : NaN;
	const canTest = can("code.test");

	useEffect(() => {
		if (!canTest || !drafts) return;
		let active = true;

		api<SavedTest[]>("/endpoints/" + endpointId + "/tests").then(
			(items) => {
				if (active) setSavedTests(items);
			},
			(cause) => {
				if (active) notify.failed("Couldn't load saved tests", { description: cause instanceof Error ? cause.message : undefined });
			},
		);

		return () => {
			active = false;
		};
	}, [endpointId, canTest, drafts]);

	useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

	function setDirty(value: boolean) {
		setDirtyState(value);
		onDirtyChange(value);
	}

	const description = "Run this route's flow against a sample request in a sandbox. Nothing is received, stored or delivered.";

	if (!drafts || !canTest)
		return (
			<Page title='Flow test' description={description}>
				<RestrictedSection title="You can't test this route's flow" permission={drafts ? "Test code" : "Read code"} scopeName={workspace.projectName} />
			</Page>
		);

	// The flow as the canvas shows it, saved or not, so a test answers "what would this do" before saving.
	const parsed = flow ? parseFlow(flow.definition) : null;
	const compiled = parsed?.flow && !parsed.problems.length ? compileFlow(parsed.flow, { allowNative: Boolean(workspace.route.forwardGroupId) }) : null;
	const scripts = compiled ? { ingress: { ...drafts.ingress, body: compiled.ingress.body }, processing: { ...drafts.processing, body: compiled.processing.body } } : drafts;
	const flowProblems = parsed?.problems ?? [];

	function expectations() {
		return {
			...(expectedDecision ? { decision: expectedDecision } : {}),
			...(stage === "ingress" && Number.isFinite(expectedStatus) ? { status: expectedStatus } : {}),
			...(stage === "ingress" && expectedBody ? { bodyContains: expectedBody } : {}),
		};
	}

	function fixture(body: string) {
		return {
			body,
			method: request.method,
			contentType: bodyContentTypes[request.format],
			headers: JSON.parse(headers),
			secrets: JSON.parse(secrets),
		};
	}

	function chooseSavedTest(id: string) {
		const saved = savedTests.find((item) => item.id === id) ?? null;
		setDirty(false);
		setSelectedTest(saved);
		setTestName(saved?.name ?? "");
		setNameError("");
		setResult(null);

		if (!saved) {
			setAssertionSource("");

			return;
		}

		const definition = saved.definition;
		setStage(definition.stage);
		setIncludeMiddleware(definition.includeMiddleware);
		setAssertionSource(definition.assertionSource);
		setHeaders(JSON.stringify(definition.fixture.headers, null, "\t"));
		setSecrets(JSON.stringify(definition.fixture.secrets, null, "\t"));
		onRequestChange({
			body: definition.fixture.body,
			method: definition.fixture.method,
			format: definition.fixture.contentType.includes("json") ? "json" : definition.fixture.contentType.includes("xml") ? "xml" : "plaintext",
		});
		setExpectedDecision(definition.expectations.decision ?? "");
		setStatusInput(definition.expectations.status === undefined ? "" : String(definition.expectations.status));
		setExpectedBody(definition.expectations.bodyContains ?? "");
	}

	async function saveTest() {
		if (!can("code.edit")) return;
		if (!testName.trim()) {
			setNameError("Name the test to save it.");

			return;
		}

		setSaving(true);
		try {
			const assertions = assertionSource.trim() ? await formatScript(assertionSource) : "";
			const definition = {
				stage,
				includeMiddleware,
				assertionSource: assertions,
				expectations: expectations(),
				fixture: fixture(request.body),
			};
			const saved = await api<{ id: string }>("/endpoints/" + endpointId + "/tests" + (selectedTest ? "/" + selectedTest.id : ""), { method: selectedTest ? "PUT" : "POST", json: { name: testName.trim(), version: selectedTest?.version ?? 0, definition } });
			const items = await api<SavedTest[]>("/endpoints/" + endpointId + "/tests");
			setSavedTests(items);
			setSelectedTest(items.find((item) => item.id === saved.id) ?? null);
			setAssertionSource(assertions);
			setDirty(false);
			notify.done(`${testName.trim()} saved`);
		} catch (cause) {
			notify.failed("Couldn't save the test", { description: cause instanceof Error ? cause.message : undefined, retry: () => void saveTest() });
		} finally {
			setSaving(false);
		}
	}

	async function deleteTest() {
		if (!selectedTest) return;
		try {
			await api("/endpoints/" + endpointId + "/tests/" + selectedTest.id, { method: "DELETE" });
			setSavedTests(await api<SavedTest[]>("/endpoints/" + endpointId + "/tests"));
			notify.done(`${selectedTest.name} deleted`);
			setSelectedTest(null);
			setTestName("");
			setDirty(false);
		} catch (cause) {
			notify.failed("Couldn't delete the test", { description: cause instanceof Error ? cause.message : undefined });
			throw cause;
		}
	}

	async function run() {
		setStatusError("");
		if (stage === "ingress" && statusInput && !Number.isFinite(expectedStatus)) {
			setStatusError("Choose an HTTP status from 100 to 599.");

			return;
		}

		const bodyless = stage === "ingress" && ["GET", "HEAD"].includes(request.method);

		setRunning(true);
		setResult(null);
		setRunError(null);
		try {
			if (!bodyless) {
				try {
					validateHttpBody(request.format, request.body);
				} catch (cause) {
					setRunError({ message: cause instanceof Error ? cause.message : "The body isn't valid.", retry: false, diagnostics: [] });

					return;
				}
			}

			const response = await api<unknown>("/endpoints/" + endpointId + "/test", {
				method: "POST",
				json: {
					stage,
					includeMiddleware,
					assertionSource,
					expectations: expectations(),
					body: scripts[stage].body,
					sharedBindings: scripts[stage].shared_bindings,
					fixture: fixture(bodyless ? "" : request.body),
				},
			});
			const outcome = unpackWire(response) as ScriptTestResult;
			setResult(outcome);
			setRanAt(new Date());
			onTrace?.(traceFromLogs(outcome.logs));
		} catch (cause) {
			// The failure stays in the result card, with the lines that didn't compile, instead of a toast that disappears.
			const code = cause instanceof ApiFailure ? cause.code : "";
			const diagnostics = cause instanceof ApiFailure ? (cause.diagnostics ?? []) : [];
			onTrace?.(undefined);
			setRunError({ message: scriptsOffCodes.includes(code) ? scriptsOffMessage : cause instanceof Error ? cause.message : "The test didn't run.", retry: !scriptsOffCodes.includes(code) && !diagnostics.length && !(cause instanceof ApiFailure && cause.status < 500), diagnostics });
		} finally {
			setRunning(false);
			// On a phone the result card is far below the Run button; bring it into view.
			if (window.matchMedia("(max-width: 1023px)").matches) resultCard.current?.scrollIntoView({ behavior: "smooth", block: "start" });
		}
	}

	const runSummary = result && ranAt ? `Ran the ${stageNames[stage].toLowerCase()} lane · ${formatTime(ranAt, { seconds: true })} · ${formatElapsed(result.durationMs)} · ${pluralize(result.middlewareCount, "middleware", "middleware")}` : "";

	const path = result ? traceFromLogs(result.logs) : [];

	const stepOf = (id: string) => (flow ? nodeById(flow.definition, id) : undefined);

	const attributedDiagnostics = runError ? attributeDiagnostics(compiled ?? flow?.state.compiled ?? null, runError.diagnostics) : [];

	const sendInPlayground = (
		<Link href='?section=playground' className='button button--sm button--ghost shrink-0'>
			<IconSend size={16} aria-hidden='true' />
			Send in Playground
		</Link>
	);

	const passed = result ? result.checks.filter((check) => check.passed).length : 0;
	const allPassed = result ? result.checks.every((check) => check.passed) : false;
	// The flow's own step trace is shown as the path, not as log lines.
	const visibleLogs = result?.logs.filter((log) => !isTraceLog(log) && (logLevel === "all" || log.level === logLevel) && log.message.toLowerCase().includes(logSearch.toLowerCase())) ?? [];

	return (
		<Page
			title='Flow test'
			description={description}
			actions={
				<>
					{can("code.edit") && (
						<Button variant='secondary' isPending={saving} isDisabled={saving} onPress={() => void saveTest()}>
							<IconDeviceFloppy size={18} aria-hidden='true' />
							Save test
						</Button>
					)}
					{workspace.scriptsEnabled ? (
						<Button isPending={running} isDisabled={running} onPress={() => void run()}>
							<IconPlayerPlay size={18} aria-hidden='true' />
							Run test
						</Button>
					) : (
						<Tooltip delay={0}>
							<Button isDisabled>
								<IconPlayerPlay size={18} aria-hidden='true' />
								Run test
							</Button>
							<Tooltip.Content>{scriptsOffMessage}</Tooltip.Content>
						</Tooltip>
					)}
				</>
			}
		>
			{!workspace.scriptsEnabled && <ProblemAlert status='warning' title={scriptsOffMessage} cause='Tests need the same script runtime as live requests.' action={{ label: "How to turn scripts on", href: scriptsOffDocs }} />}
			{flowProblems.length > 0 && <ProblemAlert status='warning' title={`The flow has ${pluralize(flowProblems.length, "problem")}, so the test runs the last saved code`} cause={flowProblems[0].message} action={{ label: "Open the flow", href: "?section=flow" }} />}

			<Card className='min-w-0'>
				{/* One wrapping row of compact controls; a column container would turn the flex basis into height. */}
				<Card.Content className='flex min-w-0 flex-row flex-wrap items-end gap-3'>
					<Select className='min-w-0 flex-[1_1_12rem]' variant='secondary' aria-label='Saved test' value={selectedTest?.id ?? ""} onChange={(key) => confirmDiscard(() => chooseSavedTest(String(key ?? "")))}>
						<Label>Saved test</Label>
						<Select.Trigger>
							<Select.Value />
							<Select.Indicator />
						</Select.Trigger>
						<Select.Popover>
							<ListBox>
								<ListBox.Item id=''>
									New test
									<ListBox.ItemIndicator />
								</ListBox.Item>
								{savedTests.map((item) => (
									<ListBox.Item key={item.id} id={item.id}>
										{item.name}
										<ListBox.ItemIndicator />
									</ListBox.Item>
								))}
							</ListBox>
						</Select.Popover>
					</Select>
					<TextField
						className='min-w-0 flex-[1_1_12rem]'
						value={testName}
						isInvalid={Boolean(nameError)}
						isDisabled={!can("code.edit")}
						onChange={(value) => {
							setTestName(value);
							setNameError("");
							setDirty(true);
						}}
					>
						<Label>Test name</Label>
						<PlainInput variant='secondary' placeholder='e.g. Challenge request' />
						<p className='text-danger min-h-4 text-xs'>{nameError}</p>
					</TextField>
					<Select
						variant='secondary'
						className='w-40 shrink-0'
						aria-label='Script stage'
						value={stage}
						onChange={(key) => {
							setStage(String(key ?? "") as Stage);
							setExpectedDecision("");
							setDirty(true);
						}}
					>
						<Label>Script</Label>
						<Select.Trigger>
							<Select.Value />
							<Select.Indicator />
						</Select.Trigger>
						<Select.Popover>
							<ListBox>
								<ListBox.Item id='ingress'>
									Ingress
									<ListBox.ItemIndicator />
								</ListBox.Item>
								<ListBox.Item id='processing'>
									Processing
									<ListBox.ItemIndicator />
								</ListBox.Item>
							</ListBox>
						</Select.Popover>
					</Select>
					<Switch
						className='mb-2 shrink-0'
						isSelected={includeMiddleware}
						onChange={(value) => {
							setIncludeMiddleware(value);
							setDirty(true);
						}}
					>
						<Switch.Content>
							<Switch.Control>
								<Switch.Thumb />
							</Switch.Control>
							<Label>Include middleware</Label>
						</Switch.Content>
					</Switch>
					{selectedTest && can("code.edit") && (
						<div className='mb-0.5 shrink-0'>
							<RowMenu
								label={`Actions for ${selectedTest.name}`}
								items={[
									{
										id: "delete",
										label: "Delete saved test…",
										icon: <IconTrash />,
										danger: true,
										onAction: () => setDeleting(true),
									},
								]}
							/>
						</div>
					)}
				</Card.Content>
			</Card>

			<div className='grid min-w-0 items-stretch gap-4 lg:grid-cols-2'>
				<Card aria-label='Test input' className='min-w-0'>
					<Card.Content className='flex min-w-0 flex-col gap-4'>
						<HttpRequestEditor
							body={request.body}
							headers={headers}
							secrets={secrets}
							format={request.format}
							method={stage === "ingress" ? request.method : undefined}
							methodLabel='Method'
							bodyLabel='Body'
							bodyTabLabel='Body'
							headersLabel='Headers'
							onBodyChange={(body) => {
								onRequestChange({ body });
								setDirty(true);
							}}
							onHeadersChange={(value) => {
								setHeaders(value);
								setDirty(true);
							}}
							onSecretsChange={(value) => {
								setSecrets(value);
								setDirty(true);
							}}
							onFormatChange={(format) => {
								onRequestChange({ format });
								setDirty(true);
							}}
							onMethodChange={(method) => {
								onRequestChange({ method });
								setDirty(true);
							}}
						/>
						<section aria-label='Expectations' className='border-separator flex min-w-0 flex-col gap-3 border-t pt-4'>
							<h3 className='text-sm font-medium'>Expectations</h3>
							<div className='flex min-w-0 flex-col gap-4'>
								<Select variant='secondary' aria-label={`${stageNames[stage]} decision`} value={expectedDecision} onChange={(key) => setExpectedDecision(String(key ?? ""))}>
									<Label>{stageNames[stage]} decision</Label>
									<Select.Trigger>
										<Select.Value />
										<Select.Indicator />
									</Select.Trigger>
									<Select.Popover>
										<ListBox>
											<ListBox.Item id=''>
												No decision check
												<ListBox.ItemIndicator />
											</ListBox.Item>
											{decisions[stage].map((decision) => (
												<ListBox.Item key={decision} id={decision}>
													{decision}
													<ListBox.ItemIndicator />
												</ListBox.Item>
											))}
										</ListBox>
									</Select.Popover>
								</Select>
								{stage === "ingress" && (
									<div className='grid min-w-0 gap-4 sm:grid-cols-2'>
										<ComboBox
											allowsCustomValue
											variant='secondary'
											isInvalid={Boolean(statusError)}
											inputValue={statusInput}
											onInputChange={(value) => {
												setStatusInput(value);
												setStatusError("");
												setDirty(true);
											}}
										>
											<Label>HTTP status</Label>
											<ComboBox.InputGroup>
												<PlainInput aria-label='HTTP status' placeholder='e.g. 200' inputMode='numeric' />
												<ComboBox.Trigger />
											</ComboBox.InputGroup>
											<ComboBox.Popover>
												<ListBox>
													{statusSuggestions.map((status) => (
														<ListBox.Item id={String(status)} key={status} textValue={String(status)}>
															{status}
															<ListBox.ItemIndicator />
														</ListBox.Item>
													))}
												</ListBox>
											</ComboBox.Popover>
											<p className='text-danger min-h-4 text-xs'>{statusError}</p>
										</ComboBox>
										<TextField
											value={expectedBody}
											onChange={(value) => {
												setExpectedBody(value);
												setDirty(true);
											}}
										>
											<Label>Response body contains</Label>
											<PlainInput variant='secondary' placeholder='Optional' />
										</TextField>
									</div>
								)}
								{assertionSource || showAssertions ? (
									<section className='flex min-w-0 flex-col gap-2' aria-label='TypeScript test assertions'>
										<h3 className='text-sm font-medium'>Assertions</h3>
										<CodeEditor
											value={assertionSource}
											onChange={(value) => {
												if (value !== assertionSource) setDirty(true);
												setAssertionSource(value);
											}}
											label='Test assertions'
											onSave={() => void saveTest()}
										/>
										<p className='text-muted text-xs'>Use test(name, callback) with expect(value).toBe(), toEqual(), toContain() or toBeTruthy().</p>
									</section>
								) : (
									<Button
										size='sm'
										variant='ghost'
										className='self-start'
										onPress={() => {
											setAssertionSource(exampleAssertionSource);
											setShowAssertions(true);
											setDirty(true);
										}}
									>
										<IconPlus size={16} aria-hidden='true' />
										Add assertion
									</Button>
								)}
							</div>
						</section>
					</Card.Content>
				</Card>

				<Card aria-label='Test result' className='min-w-0 scroll-mt-4' ref={resultCard}>
					<Card.Content className='flex min-w-0 flex-1 flex-col'>
						{runError && !running ? (
							<section aria-label='Test run failed' className='flex min-w-0 flex-col gap-3'>
								<Alert status={workspace.scriptsEnabled ? "danger" : "warning"} className='items-center'>
									<Alert.Indicator />
									<Alert.Content className='min-w-0'>
										<Alert.Title>Couldn&apos;t run the test</Alert.Title>
										<Alert.Description>{runError.message}</Alert.Description>
									</Alert.Content>
									{runError.retry && (
										<Button size='sm' variant='secondary' onPress={() => void run()}>
											Try again
										</Button>
									)}
								</Alert>
								{attributedDiagnostics.length > 0 && (
									<ul aria-label='Compile problems' className='flex min-w-0 flex-col gap-1.5 text-sm'>
										{attributedDiagnostics.slice(0, 5).map((item, index) => (
											<li key={index} className='flex min-w-0 items-baseline gap-2'>
												<span className='min-w-0 flex-1 break-words'>
													{flow ? diagnosticPlace(flow.definition, item) : `${stageNames[item.lane]} code, line ${item.line}`}: {item.diagnostic.message}
												</span>
												<Link href={item.nodeId ? `?section=flow&step=${encodeURIComponent(item.nodeId)}` : "?section=flow"} className='link shrink-0 text-xs'>
													Open in Flow
												</Link>
											</li>
										))}
									</ul>
								)}
							</section>
						) : !result ? (
							<p className='text-muted flex flex-1 items-center justify-center py-12 text-center text-sm'>{running ? "Running…" : "Run the test to see checks, the decision and logs."}</p>
						) : (
							<section aria-label='Synthetic test result' className='flex min-w-0 flex-col gap-4'>
								{result.checks.length > 0 ? (
									<Alert status={allPassed ? "success" : "danger"} className='items-center'>
										<Alert.Indicator />
										<Alert.Content className='min-w-0'>
											<Alert.Title>
												{allPassed ? "Passed" : "Failed"} · {passed} of {pluralize(result.checks.length, "check")}
											</Alert.Title>
											<Alert.Description>{runSummary}</Alert.Description>
										</Alert.Content>
										{sendInPlayground}
									</Alert>
								) : (
									<div className='flex min-w-0 flex-wrap items-center justify-between gap-2'>
										<p className='text-muted min-w-0 text-sm'>No checks · {runSummary}</p>
										{sendInPlayground}
									</div>
								)}
								{result.checks.length > 0 && (
									<ul aria-label='Test checks' className='flex min-w-0 flex-col gap-1.5'>
										{result.checks.map((check) => (
											<li key={check.name} className='flex min-w-0 items-start gap-2 text-sm'>
												{check.passed ? <IconCircleCheck size={18} aria-label='Passed' className='text-success shrink-0' /> : <IconCircleX size={18} aria-label='Failed' className='text-danger shrink-0' />}
												<span className='min-w-0 break-words'>
													{check.name}
													{check.expected !== undefined && <span className='font-mono'> {String(check.expected)}</span>}
													{!check.passed && check.actual !== undefined && <span className='text-muted'> · received {String(check.actual)}</span>}
												</span>
											</li>
										))}
									</ul>
								)}
								{path.length > 0 && (
									<div className='flex min-w-0 flex-col gap-2'>
										<h3 className='text-sm font-medium'>Path</h3>
										<ol aria-label='Steps taken' className='flex min-w-0 flex-wrap items-center gap-1.5 text-xs'>
											{path.map((item, index) => {
												const step = stepOf(item.step);

												return (
													<li key={index} className='flex min-w-0 items-center gap-1.5'>
														{index > 0 && <span className='text-muted'>→</span>}
														<Link href={`?section=flow&step=${encodeURIComponent(item.step)}`} className='border-border bg-surface hover:bg-surface-secondary flex min-w-0 items-center gap-1 rounded-lg border px-2 py-1'>
															<span className='truncate font-medium'>{step ? nodeTitle(step) : item.step}</span>
															{item.outcome && <span className='text-muted font-mono'>{item.outcome}</span>}
														</Link>
													</li>
												);
											})}
										</ol>
									</div>
								)}
								<div className='flex min-w-0 flex-col gap-2'>
									<h3 className='flex items-center gap-2 text-sm font-medium'>
										Decision
										<Chip size='sm' variant='soft' color={decisionColors[result.decision.kind] ?? "default"} className='font-mono'>
											{result.decision.kind}
										</Chip>
									</h3>
									<ScrollShadow className='max-h-64'>
										<pre aria-label='Handler decision' className='bg-field-background rounded-xl p-3 font-mono text-[0.8125rem] break-all whitespace-pre-wrap'>
											{formatJsonResult(result.decision)}
										</pre>
									</ScrollShadow>
								</div>
								<div className='flex min-w-0 flex-col gap-2'>
									<div className='flex min-w-0 flex-wrap items-end gap-2'>
										<h3 className='mr-auto text-sm font-medium'>
											Logs <span className='text-muted tabular-nums'>{result.logs.length}</span>
										</h3>
										<Select variant='secondary' className='w-36' aria-label='Log level' value={logLevel} onChange={(key) => setLogLevel(String(key ?? "all"))}>
											<Label className='sr-only'>Log level</Label>
											<Select.Trigger>
												<Select.Value />
												<Select.Indicator />
											</Select.Trigger>
											<Select.Popover>
												<ListBox>
													{["all", "debug", "info", "warn", "error"].map((level) => (
														<ListBox.Item key={level} id={level}>
															{level === "all" ? "All levels" : level}
															<ListBox.ItemIndicator />
														</ListBox.Item>
													))}
												</ListBox>
											</Select.Popover>
										</Select>
										<PlainInput aria-label='Search execution logs' placeholder='Search logs…' variant='secondary' value={logSearch} onChange={(event) => setLogSearch(event.target.value)} className='min-w-0 flex-[1_1_10rem]' />
									</div>
									{visibleLogs.length ? (
										<ScrollShadow className='max-h-72'>
											<ul className='bg-field-background flex min-w-0 flex-col gap-1 rounded-xl p-3 font-mono text-xs'>
												{visibleLogs.map((log, index) => (
													<li key={index} className='flex min-w-0 items-start gap-2'>
														<Chip size='sm' variant='soft' color={levelColors[log.level] ?? "default"} className='shrink-0 uppercase'>
															{log.level}
														</Chip>
														<span className='min-w-0 break-words'>{log.message}</span>
													</li>
												))}
											</ul>
										</ScrollShadow>
									) : (
										<p className='text-muted text-sm'>{result.logs.length ? "No logs match these filters." : "The script didn't write any logs."}</p>
									)}
								</div>
							</section>
						)}
					</Card.Content>
				</Card>
			</div>

			{selectedTest && (
				<ConfirmDialog isOpen={deleting} onClose={() => setDeleting(false)} title={`Delete ${selectedTest.name}?`} confirmLabel='Delete test' onConfirm={deleteTest}>
					Removes the saved sample request and its checks. Your flow doesn&apos;t change.
				</ConfirmDialog>
			)}

			{dirty && <span className='sr-only'>The test has unsaved changes.</span>}
		</Page>
	);
}
