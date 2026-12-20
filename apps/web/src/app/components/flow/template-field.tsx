"use client";

import { createContext, use, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Button, Popover } from "@heroui/react";
import { IconBraces } from "@tabler/icons-react";
import { Tooltip } from "@components/ui/tooltip";
import { expressionPath, splitTemplate } from "@contracts/flow-expression";
import { cn } from "@lib/cn";
import { asText, readPath, type FlowScope } from "./flow-run";

const pillClass = "mx-px inline-flex max-w-full items-center rounded-md px-1.5 align-baseline font-mono text-xs leading-[18px] select-all";

const escape = (text: string) =>
	text.replace(
		/[&<>"]/g,
		(character) =>
			({
				"&": "&amp;",
				"<": "&lt;",
				">": "&gt;",
				'"': "&quot;",
			})[character]!,
	);

/** The last part of a path, as a pill shows it: `body.data.order.id` shows `id`. */
export const shortPath = (path: string) =>
	path
		.split(/[.[\]]+/)
		.filter(Boolean)
		.at(-1) ?? path;

function pillHtml(path: string, scope: FlowScope | null) {
	const value = scope ? readPath(scope, path) : null;
	const missing = scope !== null && value === undefined;
	const title = scope ? `${path}: ${missing ? "not in this request" : asText(value) || "empty"}` : path;

	return `<span contenteditable="false" data-path="${escape(path)}" title="${escape(title)}" class="${pillClass} ${missing ? "bg-warning-soft text-warning-soft-foreground" : "bg-accent-soft text-accent-soft-foreground"}">${escape(shortPath(path))}</span>`;
}

/** A plain path shows as a pill; any other `{{ }}` expression stays text, so it can be edited like code. */
function toHtml(template: string, scope: FlowScope | null) {
	return splitTemplate(template)
		.map((part) => ("text" in part ? escape(part.text) : expressionPath(part.expression) ? pillHtml(part.expression, scope) : escape(`{{ ${part.expression} }}`)))
		.join("");
}

function fromDom(element: Node): string {
	const children = [...element.childNodes];

	return children
		.map((child, index) => {
			if (child.nodeType === Node.TEXT_NODE) return (child.textContent ?? "").replace(/​/g, "").replace(/ /g, " ");
			if (!(child instanceof HTMLElement)) return "";
			if (child.dataset.path) return `{{ ${child.dataset.path} }}`;
			if (child.tagName === "BR") return index === children.length - 1 ? "" : "\n";

			return (child.tagName === "DIV" && index ? "\n" : "") + fromDom(child);
		})
		.join("");
}

/** A field that can take a value: the node dialog inserts into the one used last. */
export type InsertTarget = {
	key: string;
	label: string;
	insert: (path: string) => void;
	element: () => HTMLElement | null;
};

type Registry = {
	register: (target: InsertTarget) => () => void;
	focus: (key: string, label: string) => void;
	insertInto: (key: string, path: string) => void;
	/** The field a clicked value goes into, and its label. */
	target: string | null;
	targetLabel: string | null;
	/** A value from Input is being dragged: every field shows it can take it. */
	dragging: boolean;
	setDragging: (dragging: boolean) => void;
	/** The tip under a focused empty field is showing: Input marks its values. */
	teaching: boolean;
	setTeaching: (teaching: boolean) => void;
	/** The values of this request, for the value button inside a field. Null before a request. */
	picker: ((onPick: (path: string) => void) => ReactNode) | null;
};

/** What a dragged value carries, besides plain text for other apps. */
export const valueDragType = "application/x-payloadbay-path";

export const FieldRegistry = createContext<Registry | null>(null);

const mappedKey = "payloadbay.flow.mapped";

/** Whether this browser has put a value into a field before; the tip under empty fields stops then. */
export const hasMapped = () => {
	try {
		return window.localStorage.getItem(mappedKey) === "1";
	} catch {
		return false;
	}
};

export const markMapped = () => {
	try {
		window.localStorage.setItem(mappedKey, "1");
	} catch {
		// Private windows can refuse storage; the tip then keeps showing.
	}
};

type TemplateFieldProps = {
	/** Names the field for inserting into it, unique in the dialog. */
	name: string;
	value: string;
	onChange: (value: string) => void;
	label: string;
	placeholder?: string;
	multiline?: boolean;
	readOnly?: boolean;
	/** Marks values the request doesn't have. */
	scope: FlowScope | null;
	invalid?: boolean;
	className?: string;
	describedBy?: string;
};

/** Text with values from the request, shown as pills. Values come from Input, by drag or click, or from the value button in the field. */
export function TemplateField({ name, value, onChange, label, placeholder: hint, multiline = false, readOnly = false, scope, invalid, className, describedBy }: TemplateFieldProps) {
	const element = useRef<HTMLDivElement>(null);
	const range = useRef<Range | null>(null);
	const enters = useRef(0);

	const registry = use(FieldRegistry);

	const [focused, setFocused] = useState(false);
	const [over, setOver] = useState(false);
	const [picking, setPicking] = useState(false);
	const [mapped, setMapped] = useState(() => typeof window === "undefined" || hasMapped());

	const last = useRef<string | null>(null);

	// The DOM is the source while typing; it is rebuilt only when the value changes from outside, or the request does.
	useLayoutEffect(() => {
		const current = element.current;
		if (!current) return;
		if (last.current === value && fromDom(current) === value) {
			for (const pill of current.querySelectorAll<HTMLElement>("[data-path]")) {
				const replacement = document.createElement("template");
				replacement.innerHTML = pillHtml(pill.dataset.path!, scope);
				const fresh = replacement.content.firstElementChild as HTMLElement;
				pill.className = fresh.className;
				pill.title = fresh.title;
			}

			return;
		}

		current.innerHTML = toHtml(value, scope);
		last.current = value;
	}, [value, scope]);

	useEffect(() => {
		const remember = () => {
			const selection = document.getSelection();
			if (selection?.rangeCount && element.current?.contains(selection.anchorNode)) range.current = selection.getRangeAt(0).cloneRange();
		};

		document.addEventListener("selectionchange", remember);

		return () => document.removeEventListener("selectionchange", remember);
	}, []);

	const emit = () => {
		const current = element.current;
		if (!current) return;
		const next = fromDom(current);
		if (!next && current.innerHTML) current.innerHTML = "";
		last.current = next;
		onChange(next);
	};

	const insert = (path: string) => {
		const current = element.current;
		if (!current) return;
		current.focus();
		const selection = document.getSelection();
		let at = range.current && current.contains(range.current.startContainer) ? range.current : null;
		if (!at) {
			at = document.createRange();
			at.selectNodeContents(current);
			at.collapse(false);
		}

		at.deleteContents();
		const template = document.createElement("template");
		template.innerHTML = pillHtml(path, scope);
		const pill = template.content.firstChild!;
		at.insertNode(pill);
		const after = document.createRange();
		after.setStartAfter(pill);
		after.collapse(true);
		selection?.removeAllRanges();
		selection?.addRange(after);
		range.current = after.cloneRange();
		markMapped();
		setMapped(true);
		emit();
	};

	useEffect(() => {
		if (!registry || readOnly) return;

		return registry.register({
			key: name,
			label,
			element: () => element.current,
			insert,
		});
	});

	const tip = focused && !readOnly && !mapped && !value && Boolean(registry);
	const setTeaching = registry?.setTeaching;

	useEffect(() => {
		if (!setTeaching || !tip) return;
		setTeaching(true);

		return () => setTeaching(false);
	}, [tip, setTeaching]);

	function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
		if (event.key !== "Enter" || event.metaKey || event.ctrlKey) return;
		event.preventDefault();
		if (multiline) document.execCommand("insertLineBreak");
	}

	const dropping = Boolean(registry?.dragging) && !readOnly;
	const target = registry?.target === name && !readOnly;
	const picker = !readOnly ? registry?.picker : null;

	return (
		<div className='group/field relative min-w-0'>
			<div
				ref={element}
				role='textbox'
				aria-label={label}
				aria-multiline={multiline || undefined}
				aria-readonly={readOnly || undefined}
				aria-invalid={invalid || undefined}
				aria-describedby={describedBy}
				data-invalid={invalid || undefined}
				data-placeholder={hint}
				data-field={name}
				contentEditable={!readOnly}
				suppressContentEditableWarning
				spellCheck={false}
				onInput={emit}
				onFocus={() => {
					setFocused(true);
					registry?.focus(name, label);
				}}
				onBlur={() => setFocused(false)}
				onDragEnter={(event) => {
					if (!dropping || !event.dataTransfer.types.includes(valueDragType)) return;
					enters.current += 1;
					setOver(true);
				}}
				onDragLeave={() => {
					enters.current = Math.max(0, enters.current - 1);
					if (!enters.current) setOver(false);
				}}
				onDragOver={(event) => {
					if (readOnly || !event.dataTransfer.types.includes(valueDragType)) return;
					event.preventDefault();
					event.dataTransfer.dropEffect = "copy";
				}}
				onDrop={(event) => {
					enters.current = 0;
					setOver(false);
					const path = event.dataTransfer.getData(valueDragType);
					const current = element.current;
					if (readOnly || !path || !current) return;
					event.preventDefault();
					// The value goes where it was dropped, between the characters under the pointer.
					const at = document.caretRangeFromPoint?.(event.clientX, event.clientY);
					if (at && current.contains(at.startContainer)) range.current = at;
					registry?.focus(name, label);
					insert(path);
				}}
				onKeyDown={onKeyDown}
				onPaste={(event) => {
					event.preventDefault();
					document.execCommand("insertText", false, event.clipboardData.getData("text/plain"));
				}}
				className={cn(
					"input input--secondary block min-h-9 w-full cursor-text leading-6 wrap-anywhere whitespace-pre-wrap",
					"empty:before:text-field-placeholder empty:before:content-[attr(data-placeholder)]",
					picker && "pr-9",
					multiline && "max-h-50 min-h-21 overflow-auto",
					tip && "rounded-b-none",
					target && "not-focus:outline-accent/60 not-focus:outline-1 not-focus:outline-offset-2 not-focus:outline-dashed",
					dropping && !over && "outline-accent outline-[1.5px] outline-offset-2 outline-dashed",
					over && "border-success bg-success-soft outline-none",
					readOnly && "cursor-default opacity-80",
					className,
				)}
			/>
			{picker && (
				<Popover isOpen={picking} onOpenChange={setPicking}>
					<Tooltip delay={400}>
						<Button isIconOnly size='sm' variant='ghost' aria-label={`Insert a value into ${label}`} className={cn("text-muted hover:text-foreground absolute top-1.5 right-1.5 size-6 min-w-0 rounded-md transition-opacity duration-100 motion-reduce:transition-none", picking ? "opacity-100" : "opacity-0 group-focus-within/field:opacity-100 group-hover/field:opacity-100 max-lg:opacity-100")}>
							<IconBraces size={14} aria-hidden='true' />
						</Button>
						<Tooltip.Content>Insert a value</Tooltip.Content>
					</Tooltip>
					<Popover.Content placement='bottom end' className='w-96 max-w-[calc(100vw-24px)] p-0'>
						<Popover.Dialog aria-label={`Values for ${label}`} className='max-h-[min(480px,calc(100dvh-96px))] overflow-y-auto p-2'>
							{picker((path) => {
								setPicking(false);
								window.setTimeout(() => registry?.insertInto(name, path), 0);
							})}
						</Popover.Dialog>
					</Popover.Content>
				</Popover>
			)}
			{tip && (
				<p className='border-border bg-surface-secondary text-muted absolute inset-x-0 top-full z-10 rounded-b-xl border border-t-0 px-3 py-2 text-xs'>
					{registry?.picker ? (
						<>
							Drag a <span className='border-border bg-surface rounded-md border px-1 font-mono'>value</span> from Input, or click one.
						</>
					) : (
						"Listen for a request to use its values here."
					)}
				</p>
			)}
		</div>
	);
}
