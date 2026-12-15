"use client";

import { useMemo, useState } from "react";
import { Autocomplete, ListBox, ListBoxItem, Select, Button, Popover, useFilter } from "react-aria-components";
import { Virtualizer, GridLayout, Size } from "react-aria-components/Virtualizer";
import { Label, ToggleButtonGroup, ToggleButton, SearchField, Popover as TonePopover } from "@heroui/react";
import { plainFieldProps } from "@components/ui/plain-input";
import data from "@emoji-mart/data";

export interface EmojiOption {
	id: string;
	name: string;
	keywords?: string[];
	skins: Array<{ native: string }>;
}

export interface EmojiPickerProps {
	value: string;
	onChange: (value: string) => void;
	label?: string;
	items?: EmojiOption[];
}

const dataset = data as unknown as { emojis: Record<string, EmojiOption>; categories: Array<{ id: string; emojis: string[] }> };
const emojiData = Object.values(dataset.emojis);
const categoryLabels: Record<string, string> = {
	people: "Smileys & people",
	nature: "Animals & nature",
	foods: "Food & drink",
	activity: "Activities",
	places: "Travel & places",
	objects: "Objects",
	symbols: "Symbols",
	flags: "Flags",
};
const categoryGlyphs: Record<string, string> = {
	people: "😀",
	nature: "🌿",
	foods: "🍎",
	activity: "⚽",
	places: "🚗",
	objects: "💡",
	symbols: "💟",
	flags: "🏁",
};
const glyph = 'inline-block leading-none tracking-normal whitespace-nowrap font-["Apple_Color_Emoji","Segoe_UI_Emoji","Noto_Color_Emoji",sans-serif] [font-variant-emoji:emoji]';
const skinNames = ["Default", "Light", "Medium light", "Medium", "Medium dark", "Dark"];

export function EmojiPicker({ value, onChange, label = "Choose emoji", items = emojiData }: EmojiPickerProps) {
	const [open, setOpen] = useState(false);
	const [tone, setTone] = useState(0);
	const [toneOpen, setToneOpen] = useState(false);
	const [category, setCategory] = useState("all");
	const [query, setQuery] = useState("");

	const categories = useMemo(() => {
		const available = new Set(items.map((item) => item.id));

		return dataset.categories.filter((entry) => entry.emojis.some((id) => available.has(id)));
	}, [items]);

	const activeCategory = categories.find((entry) => entry.id === category);

	const visibleItems = useMemo(() => {
		if (query.trim() || !activeCategory) return items;

		const ids = new Set(activeCategory.emojis);

		return items.filter((item) => ids.has(item.id));
	}, [items, activeCategory, query]);

	const { contains } = useFilter({ sensitivity: "base" });

	const selected = useMemo(() => items.find((item) => item.skins.some((skin) => skin.native === value))?.id ?? null, [items, value]);

	return (
		<Select
			aria-label={label}
			selectedKey={selected}
			isOpen={open}
			onOpenChange={setOpen}
			onSelectionChange={(key) => {
				const item = items.find((entry) => entry.id === key);
				if (item) onChange((item.skins[tone] ?? item.skins[0]).native);
			}}
		>
			<Button className='inline-flex h-6 cursor-pointer items-center justify-center text-base leading-6 transition-transform duration-250 ease-out outline-none active:scale-97 data-focus-visible:outline-2 data-focus-visible:outline-offset-2 data-focus-visible:outline-focus data-pressed:scale-97 motion-reduce:transition-none' aria-label={label}>
				<span className={glyph}>{value || "😀"}</span>
			</Button>
			<Popover className='bg-overlay shadow-overlay flex h-87.5 max-h-[calc(100dvh-24px)] w-70 max-w-[calc(100vw-24px)] flex-col overflow-hidden rounded-[calc(var(--radius)*2)] outline-none data-entering:animate-[heroui-overlay-enter-95_150ms_ease-out] data-exiting:animate-[heroui-overlay-exit_100ms_ease-out] motion-reduce:animate-none in-data-[reduce-motion=true]:animate-none' placement='bottom' offset={4}>
				<Autocomplete filter={contains} inputValue={query} onInputChange={setQuery}>
					<div className='flex min-h-0 flex-1 flex-col gap-1.5 overflow-hidden p-2'>
						<SearchField aria-label='Search emoji' variant='secondary'>
							<SearchField.Group className='pr-2'>
								<SearchField.Input {...plainFieldProps} className='min-w-0' placeholder='Search emoji…' />
								<TonePopover isOpen={toneOpen} onOpenChange={setToneOpen}>
									<Button slot={null} className='hover:bg-default inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-[calc(var(--radius)*0.75)] text-base' aria-label='Select skin tone'>
										<span className={glyph}>{["✋", "✋🏻", "✋🏼", "✋🏽", "✋🏾", "✋🏿"][tone]}</span>
									</Button>
									<TonePopover.Content placement='bottom end'>
										<TonePopover.Dialog aria-label='Skin tone' className='p-1'>
											<ToggleButtonGroup
												aria-label='Skin tone'
												selectionMode='single'
												disallowEmptySelection
												selectedKeys={new Set([String(tone)])}
												className='flex gap-0.5'
												onSelectionChange={(keys) => {
													const next = [...keys][0];
													if (next !== undefined) {
														setTone(Number(next));
														setToneOpen(false);
													}
												}}
											>
												{skinNames.map((name, index) => (
													<ToggleButton variant='ghost' id={String(index)} key={name} aria-label={`${name} skin tone`} className='size-auto h-auto min-h-0 w-auto min-w-0 rounded-[calc(var(--radius)*2)] border-0 p-1 text-xl leading-none'>
														<span className={glyph}>{["✋", "✋🏻", "✋🏼", "✋🏽", "✋🏾", "✋🏿"][index]}</span>
													</ToggleButton>
												))}
											</ToggleButtonGroup>
										</TonePopover.Dialog>
									</TonePopover.Content>
								</TonePopover>
							</SearchField.Group>
						</SearchField>
						<ToggleButtonGroup
							aria-label='Emoji category'
							selectionMode='single'
							disallowEmptySelection
							selectedKeys={new Set([query.trim() ? "all" : (activeCategory?.id ?? "all")])}
							className='flex shrink-0 gap-px overflow-x-auto'
							onSelectionChange={(keys) => {
								const next = [...keys][0];
								if (next !== undefined) {
									setCategory(String(next));
									setQuery("");
								}
							}}
						>
							<ToggleButton id='all' variant='ghost' aria-label='All emoji' className='h-7.5 min-h-7.5 w-7 min-w-7 flex-[1_0_28px] p-0 text-base data-selected:bg-default'>
								▦
							</ToggleButton>
							{categories.map((entry) => (
								<ToggleButton key={entry.id} id={entry.id} variant='ghost' aria-label={categoryLabels[entry.id]} className='h-7.5 min-h-7.5 w-7 min-w-7 flex-[1_0_28px] p-0 text-base data-selected:bg-default'>
									<span className={glyph}>{categoryGlyphs[entry.id]}</span>
								</ToggleButton>
							))}
						</ToggleButtonGroup>
						<Label className='sr-only'>Emoji</Label>
						<Virtualizer
							layout={GridLayout}
							layoutOptions={{
								minItemSize: new Size(36, 36),
								maxItemSize: new Size(36, 36),
								minSpace: new Size(2, 2),
								preserveAspectRatio: true,
							}}
						>
							<ListBox aria-label='Emoji grid' layout='grid' className='min-h-0 w-full flex-1 scroll-p-1 overflow-auto pt-1 outline-none' dependencies={[tone]} items={visibleItems} renderEmptyState={() => <p className='p-4 text-sm text-muted'>No emoji found</p>}>
								{(item) => (
									<ListBoxItem id={item.id} textValue={`${item.name} ${item.keywords?.join(" ") ?? ""}`} aria-label={(item.skins[tone] ?? item.skins[0]).native} className='data-focused:bg-default data-hovered:bg-default data-pressed:bg-default-hover data-selected:bg-default-hover flex size-full cursor-pointer items-center justify-center rounded-(--radius) text-2xl outline-none data-focus-visible:shadow-[inset_0_0_0_2px_var(--focus)]'>
										<span className={glyph}>{(item.skins[tone] ?? item.skins[0]).native}</span>
									</ListBoxItem>
								)}
							</ListBox>
						</Virtualizer>
					</div>
				</Autocomplete>
			</Popover>
		</Select>
	);
}
