"use client";

import { Children, isValidElement, useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { Button, Tooltip, toast } from "@heroui/react";
import { IconCheck, IconCopy } from "@tabler/icons-react";
import { Streamdown } from "streamdown";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkBreaks from "remark-breaks";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import type { BundledLanguage, ThemedToken } from "shiki/bundle/web";

const markdownClass =
	"text-sm leading-normal wrap-anywhere [&>*+*]:mt-2 [&_a]:text-inherit [&_a]:underline [&_blockquote]:border-l-[3px] [&_blockquote]:border-border [&_blockquote]:pl-4 [&_blockquote]:text-muted [&_blockquote]:italic [&_h1]:text-xl [&_h1]:leading-7 [&_h1]:font-semibold [&_h2]:text-lg [&_h2]:leading-[1.35] [&_h2]:font-semibold [&_h3]:text-base [&_h3]:leading-[1.35] [&_h3]:font-semibold [&_ol]:list-decimal [&_ol]:pl-6 [&_table]:w-full [&_table]:table-auto [&_table]:border-collapse [&_table]:overflow-auto [&_td]:border [&_td]:border-border [&_td]:px-3 [&_td]:py-2 [&_th]:border [&_th]:border-border [&_th]:bg-surface-secondary [&_th]:px-3 [&_th]:py-2 [&_ul]:list-disc [&_ul]:pl-6 [&_:not(pre)>code]:rounded-sm [&_:not(pre)>code]:bg-default [&_:not(pre)>code]:px-1 [&_:not(pre)>code]:py-0.5 [&_:not(pre)>code]:font-mono";

export interface CodeBlockProps {
	code: string;
	language?: BundledLanguage | "text";
	title?: ReactNode;
	lineNumbers?: boolean;
}

/** Readable names for highlighter ids, so a code block never shows an internal id such as "shellscript". */
const languageLabels: Record<string, string> = {
	shellscript: "Shell",
	text: "Text",
	json: "JSON",
	yaml: "YAML",
	javascript: "JavaScript",
	typescript: "TypeScript",
	http: "HTTP",
	python: "Python",
	sql: "SQL",
	html: "HTML",
};

export function CodeBlock({ code, language = "text", title, lineNumbers = false }: CodeBlockProps) {
	const [highlight, setHighlight] = useState<{ code: string; language: string; lines: ThemedToken[][] } | null>(null);
	const [copied, setCopied] = useState(false);

	const reduced = useReducedMotion();

	useEffect(() => {
		let active = true;
		let request = 0;

		function highlightCode() {
			const revision = ++request;
			const dark = document.documentElement.dataset.theme === "dark" || getComputedStyle(document.documentElement).colorScheme.includes("dark");
			import("shiki/bundle/web")
				.then(({ codeToTokens }) => codeToTokens(code, { lang: language, theme: dark ? "github-dark" : "github-light" }))
				.then((result) => {
					if (active && revision === request) setHighlight({ code, language, lines: result.tokens });
				})
				.catch(() => {
					/* Unsupported languages remain escaped plain text. */
				});
		}

		highlightCode();
		const observer = new MutationObserver(highlightCode);
		observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class"] });

		return () => {
			active = false;
			observer.disconnect();
		};
	}, [code, language]);

	useEffect(() => {
		if (!copied) return;
		const timer = setTimeout(() => setCopied(false), 2000);

		return () => clearTimeout(timer);
	}, [copied]);

	const lines = highlight?.code === code && highlight.language === language ? highlight.lines : code.split("\n").map((content) => [{ content }]);

	const displayed = code.endsWith("\n") && lines.at(-1)?.every((token) => token.content === "") ? lines.slice(0, -1) : lines;

	return (
		<figure className='bg-surface-secondary my-2 overflow-hidden rounded-2xl border-0'>
			<figcaption className='text-foreground flex items-center justify-between px-3 pt-2 text-sm'>
				<span className='text-muted text-xs uppercase'>{title ?? languageLabels[language] ?? language}</span>
				<Tooltip>
					<Button
						isIconOnly
						variant='ghost'
						size='sm'
						aria-label={copied ? "Copied code" : "Copy code"}
						onPress={async () => {
							try {
								await navigator.clipboard.writeText(code);
								setCopied(true);
							} catch {
								toast.danger("Could not copy code");
							}
						}}
					>
						<AnimatePresence mode='wait' initial={false}>
							<motion.span key={copied ? "copied" : "copy"} className='inline-flex' initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.25, filter: "blur(4px)" }} animate={{ opacity: 1, scale: 1, filter: "blur(0px)" }} exit={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.25, filter: "blur(4px)" }} transition={reduced ? { duration: 0.12 } : { type: "spring", bounce: 0, duration: 0.3 }}>
								{copied ? <IconCheck size={16} /> : <IconCopy size={16} />}
							</motion.span>
						</AnimatePresence>
					</Button>
					<Tooltip.Content>{copied ? "Copied" : "Copy code"}</Tooltip.Content>
				</Tooltip>
			</figcaption>
			<pre className='max-h-105 overflow-auto px-3 py-2 font-mono text-[13px] leading-relaxed [tab-size:4]' tabIndex={0} aria-label={`${typeof title === "string" ? title : (languageLabels[language] ?? language)} code`}>
				<code>
					{displayed.map((line, index) => (
						<span key={index}>
							{lineNumbers && (
								<span className='text-muted mr-4 inline-block min-w-[3ch] text-right select-none' aria-hidden='true'>
									{index + 1}
								</span>
							)}
							{line.map((token, part) => (
								<span key={part} className='text-(--token-color)' style={{ "--token-color": "color" in token && typeof token.color === "string" ? token.color : undefined } as CSSProperties}>
									{token.content}
								</span>
							))}
							{"\n"}
						</span>
					))}
				</code>
			</pre>
		</figure>
	);
}

export function Markdown({ children, streaming = false, isAnimating = false }: { children: string; streaming?: boolean; isAnimating?: boolean }) {
	if (streaming)
		return (
			<div className={markdownClass}>
				<Streamdown mode='streaming' isAnimating={isAnimating} skipHtml controls={false} remarkPlugins={[remarkGfm, remarkBreaks]}>
					{children}
				</Streamdown>
			</div>
		);

	return (
		<div className={markdownClass}>
			<ReactMarkdown
				remarkPlugins={[remarkGfm, remarkBreaks]}
				skipHtml
				components={{
					pre: ({ children: contents }) => {
						const code = Children.toArray(contents).find((child) => isValidElement<{ className?: string; children?: ReactNode }>(child));
						if (!isValidElement<{ className?: string; children?: ReactNode }>(code)) return <pre>{contents}</pre>;
						const language = /\blanguage-([\w+-]+)/.exec(code.props.className ?? "")?.[1] ?? "text";

						return <CodeBlock code={String(code.props.children ?? "")} language={language as BundledLanguage} />;
					},
				}}
			>
				{children}
			</ReactMarkdown>
		</div>
	);
}
