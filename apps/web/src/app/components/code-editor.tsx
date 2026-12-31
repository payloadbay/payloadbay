"use client";

import type { CompilationDiagnostic } from "@contracts/compilation";
import { helperModuleBindings } from "@lib/helper-resolution";
import { ErrorState } from "@components/ui/page-state";
import { pluralize } from "@lib/format";
import { notify } from "@lib/feedback";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { scriptFrame, formatScript, type ScriptStage } from "@lib/script-document";
import { api } from "@lib/api-client";
import { sdkDeclarations } from "@sdk/declarations.generated";
import { Button, Disclosure } from "@heroui/react";
import type { editor as MonacoEditor } from "monaco-editor";

type CodeEditorProps = {
	value: string;
	onChange: (value: string) => void;
	label: string;
	readOnly?: boolean;
	diagnostics?: CompilationDiagnostic[];
	language?: "typescript" | "json" | "xml" | "plaintext";
	stage?: ScriptStage;
	bindings?: Record<string, string>;
	/** Gets the text as it is in the editor right now; the page may not have rendered the last change yet. */
	onSave?: (value: string) => void;
	helperScope?: { type: "instance" | "organization" | "workspace" | "project"; id: string };
	/** Shows a status bar under the editor (language, cursor, problems); the node fills its right side, such as the saved version. */
	status?: ReactNode;
	/** Height of the editor surface; defaults to `h-96`. */
	heightClassName?: string;
	/** Take the height of the container, which must have one, instead of `heightClassName`. */
	fill?: boolean;
	/** Reports how many problems the editor lists, so pages can flag a draft that can't be published yet. */
	onProblemsChange?: (count: number) => void;
};

/** Monaco needs hex colors; the theme tokens are oklch, so let the browser convert them. */
function tokenColor(name: string, fallback: string) {
	const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
	if (!value) return fallback;
	const canvas = document.createElement("canvas");
	canvas.width = canvas.height = 1;
	const context = canvas.getContext("2d");
	if (!context) return fallback;
	context.fillStyle = fallback;
	context.fillStyle = value;
	context.fillRect(0, 0, 1, 1);
	const [red, green, blue] = context.getImageData(0, 0, 1, 1).data;

	return "#" + [red, green, blue].map((channel) => channel.toString(16).padStart(2, "0")).join("");
}

const languageNames = {
	typescript: "TypeScript",
	json: "JSON",
	xml: "XML",
	plaintext: "Plain text",
} as const;

export function CodeEditor({ value, onChange, label, readOnly = false, language = "typescript", stage, bindings, onSave, helperScope, diagnostics, status, heightClassName = "h-96", fill = false, onProblemsChange }: CodeEditorProps) {
	const helperType = helperScope?.type;
	const helperId = helperScope?.id;

	const container = useRef<HTMLDivElement>(null);
	const editor = useRef<MonacoEditor.IStandaloneCodeEditor | null>(null);

	const frame = scriptFrame(/^\s*(?:import|export)\s/m.test(value) ? undefined : stage, bindings);
	const prefix = frame.prefix;
	const suffix = frame.suffix;
	const hidden = stage === "ingress_code" || stage === "processing_code";

	const current = useRef(prefix + value + suffix);
	const save = useRef(onSave);
	const changed = useRef(onChange);
	const locked = useRef(readOnly);
	const [error, setError] = useState("");
	const [ready, setReady] = useState(false);
	const [problems, setProblems] = useState<MonacoEditor.IMarker[]>([]);
	const [cursor, setCursor] = useState({ line: 1, column: 1 });

	useEffect(() => {
		changed.current = onChange;
		save.current = onSave;
	}, [onChange, onSave]);

	useEffect(() => {
		current.current = prefix + value + suffix;
		const instance = editor.current;
		const model = instance?.getModel();
		if (!instance || !model || model.getValue() === current.current) return;
		// One undoable edit instead of setValue, so Undo brings back code replaced by a template, Format or an import.
		instance.pushUndoStop();
		model.pushEditOperations(instance.getSelections() ?? [], [{ range: model.getFullModelRange(), text: current.current }], () => null);
		instance.pushUndoStop();
	}, [value, prefix, suffix]);

	useEffect(() => {
		locked.current = readOnly;
		editor.current?.updateOptions({ readOnly });
	}, [readOnly]);

	useEffect(() => {
		let disposed = false;
		let subscription: { dispose(): void } | undefined;
		let observer: MutationObserver | undefined;
		const cleanups: { dispose(): void }[] = [];

		const dark = () => document.documentElement.classList.contains("dark") || document.documentElement.dataset.theme === "dark";

		async function mount() {
			try {
				const monaco = await import("monaco-editor");
				const typescript = await import("monaco-editor/languages/features/typescript/register.js");
				if (language === "json") await import("monaco-editor/languages/features/json/register.js");
				if (language === "xml") await import("monaco-editor/languages/definitions/xml/register.js");
				if (disposed || !container.current) return;
				(globalThis as typeof globalThis & { MonacoEnvironment?: unknown }).MonacoEnvironment = {
					getWorker: (_: string, language: string) => (language === "typescript" || language === "javascript" ? new Worker(new URL("monaco-editor/languages/features/typescript/ts.worker.js", import.meta.url), { type: "module" }) : language === "json" ? new Worker(new URL("monaco-editor/languages/features/json/json.worker.js", import.meta.url), { type: "module" }) : new Worker(new URL("monaco-editor/editor/editor.worker.js", import.meta.url), { type: "module" })),
				};
				typescript.typescriptDefaults.setCompilerOptions({
					target: typescript.ScriptTarget.ESNext,
					module: typescript.ModuleKind.ESNext,
					moduleResolution: typescript.ModuleResolutionKind.NodeJs,
					strict: true,
					// Like the compiler: request data is untyped, so a callback over it has no type either.
					noImplicitAny: false,
					lib: ["lib.es2022.d.ts", "lib.webworker.d.ts"],
				});
				typescript.typescriptDefaults.setModeConfiguration({ ...typescript.typescriptDefaults.modeConfiguration, documentRangeFormattingEdits: false, onTypeFormattingEdits: false });
				typescript.typescriptDefaults.setDiagnosticsOptions({ noSemanticValidation: false, noSyntaxValidation: false });
				// Body already names the platform fetch-body interface; the SDK body remains available as PayloadBay.Body.
				const contextTypes = [...sdkDeclarations.matchAll(/^export type (\w+)/gm)].map((match) => match[1]).filter((name) => name !== "Body");
				const declarations = `declare namespace PayloadBay {\n${sdkDeclarations}\n}\n` + contextTypes.map((name) => `type ${name} = PayloadBay.${name};`).join("\n");
				const sdk = typescript.typescriptDefaults.addExtraLib(declarations, "file:///payloadbay-sdk.d.ts");
				const available: { id: string; name: string; scope: { type: string } }[] = helperType && helperId ? await api("/shared-code?scopeType=" + helperType + "&scopeId=" + helperId) : [];
				const modules = helperModuleBindings(available, bindings);
				await Promise.all(
					[...modules.entries()].map(async ([name, id]) => {
						const helper = await api<{ source: string }>("/shared-code/" + encodeURIComponent(id));
						if (disposed) return;
						cleanups.push(typescript.typescriptDefaults.addExtraLib(helper.source, "file:///node_modules/@shared/" + name + "/index.ts"));
					}),
				);
				cleanups.push(sdk);
				cleanups.push(
					monaco.languages.registerCompletionItemProvider("typescript", {
						triggerCharacters: ["/", '"', "'"],
						provideCompletionItems: (model, position) => {
							if (model.uri.toString() !== editor.current?.getModel()?.uri.toString()) return { suggestions: [] };
							const line = model.getLineContent(position.lineNumber).slice(0, position.column - 1);
							const match = /(?:from\s*|import\s*)["']([^"']*)$/.exec(line);
							if (!match) return { suggestions: [] };

							return {
								suggestions: [...modules.keys()].map((name) => ({
									label: "@shared/" + name,
									insertText: "@shared/" + name,
									kind: monaco.languages.CompletionItemKind.Module,
									detail: "Saved helper module",
									range: new monaco.Range(position.lineNumber, position.column - match[1].length, position.lineNumber, position.column),
								})),
							};
						},
					}),
				);
				// The editor takes the app's field and surface colors so it reads as part of the card, not a foreign widget.
				const theme = () => {
					const isDark = dark();
					monaco.editor.defineTheme("payloadbay", {
						base: isDark ? "vs-dark" : "vs",
						inherit: true,
						rules: [],
						colors: {
							"editor.background": tokenColor("--field-background", isDark ? "#1e1e1e" : "#ffffff"),
							"editorGutter.background": tokenColor("--field-background", isDark ? "#1e1e1e" : "#ffffff"),
							"editor.lineHighlightBackground": tokenColor("--surface-secondary", isDark ? "#2a2d2e" : "#f3f3f3"),
						},
					});

					return "payloadbay";
				};

				const instance = monaco.editor.create(container.current, {
					model: monaco.editor.createModel(current.current, language, monaco.Uri.parse("file:///scripts/" + crypto.randomUUID() + (language === "typescript" ? ".ts" : language === "json" ? ".json" : language === "xml" ? ".xml" : ".txt"))),
					theme: theme(),
					ariaLabel: label,
					readOnly: locked.current,
					automaticLayout: true,
					minimap: { enabled: false },
					fontSize: 13,
					tabSize: 4,
					insertSpaces: false,
					scrollBeyondLastLine: false,
					scrollbar: { alwaysConsumeMouseWheel: false },
					wordWrap: window.matchMedia("(max-width: 639px)").matches ? "on" : "off",
					fixedOverflowWidgets: true,
					padding: { top: 12, bottom: 12 },
				});
				editor.current = instance;
				cleanups.push(instance.onDidChangeCursorPosition((event) => setCursor({ line: event.position.lineNumber, column: event.position.column })));
				cleanups.push(
					monaco.editor.onDidChangeMarkers((resources) => {
						const model = instance.getModel();
						if (!model || !resources.some((resource) => resource.toString() === model.uri.toString())) return;
						setProblems(monaco.editor.getModelMarkers({ resource: model.uri }).filter((marker) => marker.severity >= monaco.MarkerSeverity.Warning));
					}),
				);
				cleanups.push(
					monaco.languages.registerDocumentFormattingEditProvider(
						{ language, pattern: instance.getModel()!.uri.path },
						{
							provideDocumentFormattingEdits: async (model) => {
								if (locked.current) return [];
								const text = model.getValue();
								const body = prefix ? text.slice(prefix.length, -suffix.length) : text;

								return [{ range: model.getFullModelRange(), text: prefix + (language === "typescript" ? await formatScript(body, stage, bindings) : language === "json" ? JSON.stringify(JSON.parse(body), null, "\t") + "\n" : body) + suffix }];
							},
						},
					),
				);
				let restoring = false;
				let accepted = instance.getValue();
				subscription = instance.onDidChangeModelContent(() => {
					if (restoring) return;
					const next = instance.getValue();
					if (prefix && (!next.startsWith(prefix) || !next.endsWith(suffix))) {
						restoring = true;
						instance.setValue(accepted);
						instance.setPosition({ lineNumber: prefix.split("\n").length, column: 1 });
						restoring = false;

						return;
					}

					accepted = next;
					changed.current(prefix ? next.slice(prefix.length, -suffix.length) : next);
				});
				if (prefix && hidden) {
					// A Code node's frame is the same for every node: hidden, with line numbers counted from the user's first line.
					const lines = prefix.split("\n").length - 1;
					(instance as unknown as { setHiddenAreas(ranges: unknown[]): void }).setHiddenAreas([new monaco.Range(1, 1, lines, 1), new monaco.Range(instance.getModel()!.getLineCount() - suffix.split("\n").length + 2, 1, instance.getModel()!.getLineCount(), 1)]);
					instance.updateOptions({ lineNumbers: (line) => (line > lines ? String(line - lines) : "") });
					instance.setPosition({ lineNumber: lines + 1, column: 1 });
				} else if (prefix) {
					instance.setPosition({ lineNumber: prefix.split("\n").length, column: 1 });
					instance.createDecorationsCollection([{ range: new monaco.Range(1, 1, prefix.split("\n").length - 1, 1000), options: { isWholeLine: true, className: "bg-default/40" } }]);
				}

				cleanups.push(
					instance.onKeyDown((event) => {
						if (prefix && (event.ctrlKey || event.metaKey) && event.keyCode === monaco.KeyCode.KeyA) {
							event.preventDefault();
							event.stopPropagation();
							const model = instance.getModel()!;
							const start = model.getPositionAt(prefix.length);
							const end = model.getPositionAt(model.getValueLength() - suffix.length);
							instance.setSelection(new monaco.Range(start.lineNumber, start.column, end.lineNumber, end.column));
						}
					}),
				);
				cleanups.push(
					instance.addAction({
						id: "payloadbay.save",
						label: "Save draft",
						keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS],
						run: () => {
							const text = instance.getValue();
							save.current?.(prefix ? text.slice(prefix.length, -suffix.length) : text);
						},
					}),
				);
				cleanups.push(
					instance.addAction({
						id: "payloadbay.format",
						label: "Format document",
						keybindings: [monaco.KeyMod.Shift | monaco.KeyMod.Alt | monaco.KeyCode.KeyF],
						run: async () => {
							if (locked.current) return;
							try {
								const text = instance.getValue();
								const body = prefix ? text.slice(prefix.length, -suffix.length) : text;
								changed.current(language === "typescript" ? await formatScript(body, stage, bindings) : language === "json" ? JSON.stringify(JSON.parse(body), null, "\t") + "\n" : body);
							} catch {
								notify.failed("Couldn't format", { description: "Fix the problems listed under the editor first." });
							}
						},
					}),
				);
				if (!disposed) setReady(true);
				observer = new MutationObserver(() => monaco.editor.setTheme(theme()));
				observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme"] });
				if (language === "typescript") {
					const getWorker = await typescript.getTypeScriptWorker();
					const languageWorker = await getWorker(instance.getModel()!.uri);
					await languageWorker.getQuickInfoAtPosition(instance.getModel()!.uri.toString(), Math.max(0, prefix.indexOf(hidden ? "body" : "ctx")));
				}
			} catch {
				if (!disposed) setError("The code editor didn't load.");
			}
		}

		void mount();

		return () => {
			disposed = true;
			subscription?.dispose();
			for (const cleanup of cleanups) cleanup.dispose();
			observer?.disconnect();
			const model = editor.current?.getModel();
			editor.current?.dispose();
			model?.dispose();
			editor.current = null;
		};
	}, [label, prefix, suffix, stage, hidden, bindings, helperType, helperId, language]);

	// Lines count from what is shown: a Code node's frame is hidden above its first line.
	const hiddenLines = hidden ? prefix.split("\n").length - 1 : 0;
	const listedProblems = [...new Map([...problems.map((problem) => ({ line: problem.startLineNumber - hiddenLines, column: problem.startColumn, message: problem.message })), ...(diagnostics ?? [])].map((problem) => [`${problem.line}:${problem.message}`, problem])).values()];
	const problemCount = listedProblems.length;

	useEffect(() => {
		onProblemsChange?.(problemCount);
	}, [problemCount, onProblemsChange]);

	const corners = status === undefined ? "rounded-lg" : "rounded-t-lg";

	return (
		<div className={fill ? "flex h-full min-w-0 w-full flex-col" : "min-w-0 w-full"}>
			{prefix && !hidden && <p className='text-muted mb-2 text-xs'>Shaded lines are fixed. Point at ctx to see what it offers.</p>}
			<div className={`relative ${fill ? "min-h-48 flex-1" : heightClassName}`}>
				{!ready && !error && (
					// The code is readable at once; the editor replaces this plain copy when it has loaded.
					<pre aria-hidden='true' className={`border-border bg-field-background text-muted absolute inset-0 z-10 overflow-hidden border px-4 py-3 font-mono text-[13px] leading-[19px] whitespace-pre ${corners}`}>
						{hidden ? value : prefix + value + suffix}
					</pre>
				)}
				{error ? (
					<div className={`border-border flex h-full items-center justify-center border ${corners}`}>
						<ErrorState title={error} description='Reload the page to try again.' onRetry={() => window.location.reload()} retryLabel='Reload' />
					</div>
				) : (
					<div ref={container} className={`border-border h-full min-w-0 w-full overflow-hidden border ${corners}`} />
				)}
			</div>
			{status !== undefined && (
				<div className='border-border text-muted flex min-h-8 min-w-0 flex-wrap items-center gap-x-4 gap-y-1 rounded-b-lg border border-t-0 px-3 py-1 text-xs'>
					<span>{languageNames[language]}</span>
					<span className='tabular-nums'>
						Ln {cursor.line - hiddenLines}, Col {cursor.column}
					</span>
					<span className={listedProblems.length ? "text-danger" : undefined}>{listedProblems.length ? pluralize(listedProblems.length, "problem") : "No problems"}</span>
					{readOnly && <span>Read-only</span>}
					{status && <span className='ms-auto min-w-0 truncate'>{status}</span>}
				</div>
			)}
			{listedProblems.length > 0 && (
				<section aria-label='Code problems'>
					<Disclosure defaultExpanded className='mt-3 rounded-lg border border-border p-3'>
						<Disclosure.Heading>
							<Disclosure.Trigger className='flex w-full items-center justify-between gap-2 font-medium'>
								Problems ({listedProblems.length})
								<Disclosure.Indicator />
							</Disclosure.Trigger>
						</Disclosure.Heading>
						<Disclosure.Content>
							<Disclosure.Body>
								<ul className='mt-2 flex flex-col gap-2'>
									{listedProblems.map((problem, index) => (
										<li key={index}>
											<Button
												variant='ghost'
												className='h-auto w-full justify-start whitespace-normal text-left text-sm'
												onPress={() => {
													editor.current?.setPosition({ lineNumber: problem.line + hiddenLines, column: problem.column });
													editor.current?.revealLineInCenter(problem.line + hiddenLines);
													editor.current?.focus();
												}}
											>
												Line {problem.line}: {problem.message}
											</Button>
										</li>
									))}
								</ul>
							</Disclosure.Body>
						</Disclosure.Content>
					</Disclosure>
				</section>
			)}
		</div>
	);
}
