"use client";

import type { CompilationDiagnostic } from "@contracts/compilation";
import { scriptTestContextDeclaration } from "@contracts/script-test";
import { helperModuleBindings } from "@lib/helper-resolution";
import { LoadingState } from "@components/ui/page-state";
import { pluralize } from "@lib/format";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { scriptFrame, formatScript, type ScriptStage } from "@lib/script-document";
import { api } from "@lib/api-client";
import { sdkDeclarations } from "@sdk/declarations.generated";
import { Alert, Button, Disclosure } from "@heroui/react";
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
	onSave?: () => void;
	helperScope?: { type: "instance" | "organization" | "workspace" | "project"; id: string };
	/** Shows a status bar under the editor (language, cursor, problems); the node fills its right side, such as the saved version. */
	status?: ReactNode;
	/** Height of the editor surface; defaults to `h-96`. */
	heightClassName?: string;
};

const languageNames = {
	typescript: "TypeScript",
	json: "JSON",
	xml: "XML",
	plaintext: "Plain text",
} as const;

export function CodeEditor({ value, onChange, label, readOnly = false, language = "typescript", stage, bindings, onSave, helperScope, diagnostics, status, heightClassName = "h-96" }: CodeEditorProps) {
	const helperType = helperScope?.type;
	const helperId = helperScope?.id;

	const container = useRef<HTMLDivElement>(null);
	const editor = useRef<MonacoEditor.IStandaloneCodeEditor | null>(null);

	const frame = scriptFrame(/^\s*(?:import|export)\s/m.test(value) ? undefined : stage, bindings);
	const prefix = frame.prefix;
	const suffix = frame.suffix;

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
		if (editor.current && editor.current.getValue() !== current.current) editor.current.setValue(current.current);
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

		const theme = () => (document.documentElement.classList.contains("dark") || document.documentElement.dataset.theme === "dark" ? "vs-dark" : "vs");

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
					lib: ["lib.es2022.d.ts", "lib.webworker.d.ts"],
				});
				typescript.typescriptDefaults.setModeConfiguration({ ...typescript.typescriptDefaults.modeConfiguration, documentRangeFormattingEdits: false, onTypeFormattingEdits: false });
				typescript.typescriptDefaults.setDiagnosticsOptions({ noSemanticValidation: false, noSyntaxValidation: false });
				// Body already names the platform fetch-body interface; the SDK body remains available as PayloadBay.Body.
				const contextTypes = [...sdkDeclarations.matchAll(/^export type (\w+)/gm)].map((match) => match[1]).filter((name) => name !== "Body");
				const declarations = scriptTestContextDeclaration + `declare namespace PayloadBay {\n${sdkDeclarations}\n}\n` + contextTypes.map((name) => `type ${name} = PayloadBay.${name};`).join("\n");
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
				const instance = monaco.editor.create(container.current, {
					model: monaco.editor.createModel(current.current, language, monaco.Uri.parse("file:///scripts/" + crypto.randomUUID() + (language === "typescript" ? ".ts" : language === "json" ? ".json" : language === "xml" ? ".xml" : ".txt"))),
					theme: theme(),
					ariaLabel: label,
					readOnly: locked.current,
					automaticLayout: true,
					minimap: { enabled: false },
					fontSize: 14,
					tabSize: 4,
					insertSpaces: false,
					scrollBeyondLastLine: false,
					scrollbar: { alwaysConsumeMouseWheel: false },
					wordWrap: "off",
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
				if (prefix) {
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
						run: () => save.current?.(),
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
								setError("Fix the document syntax before formatting.");
							}
						},
					}),
				);
				observer = new MutationObserver(() => monaco.editor.setTheme(theme()));
				observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme"] });
				if (language === "typescript") {
					const getWorker = await typescript.getTypeScriptWorker();
					const languageWorker = await getWorker(instance.getModel()!.uri);
					await languageWorker.getQuickInfoAtPosition(instance.getModel()!.uri.toString(), Math.max(0, prefix.indexOf("ctx")));
				}

				if (!disposed) setReady(true);
			} catch {
				if (!disposed) setError("Could not load the code editor. Reload this page to retry.");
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
	}, [label, prefix, suffix, stage, bindings, helperType, helperId, language]);

	const listedProblems = [...new Map([...problems.map((problem) => ({ line: problem.startLineNumber, column: problem.startColumn, message: problem.message })), ...(diagnostics ?? [])].map((problem) => [`${problem.line}:${problem.column}:${problem.message}`, problem])).values()];

	return (
		<div className='min-w-0 w-full'>
			{error && (
				<Alert status='danger' role='alert' className='mb-2'>
					<Alert.Indicator />
					<Alert.Content>
						<Alert.Description>{error}</Alert.Description>
					</Alert.Content>
				</Alert>
			)}
			{prefix && <p className='text-muted mb-2 text-xs'>The shaded lines stay fixed. Hover ctx to see what it offers.</p>}
			<div className='relative'>
				{!ready && !error && (
					<div className='bg-background absolute inset-0 z-10 flex items-center justify-center rounded-lg'>
						<LoadingState label='Loading code editor…' />
					</div>
				)}
				<div ref={container} className={`border-border min-w-0 w-full overflow-hidden border ${status === undefined ? "rounded-lg" : "rounded-t-lg"} ${heightClassName}`} />
			</div>
			{status !== undefined && (
				<div className='border-border text-muted flex min-h-8 min-w-0 flex-wrap items-center gap-x-4 gap-y-1 rounded-b-lg border border-t-0 px-3 py-1 text-xs'>
					<span>{languageNames[language]}</span>
					<span className='tabular-nums'>
						Ln {cursor.line}, Col {cursor.column}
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
							<Disclosure.Trigger className='font-medium'>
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
													editor.current?.setPosition({ lineNumber: problem.line, column: problem.column });
													editor.current?.revealLineInCenter(problem.line);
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
