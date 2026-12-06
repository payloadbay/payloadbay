"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Button, Kbd, Modal, SearchField } from "@heroui/react";
import { IconSearch } from "@tabler/icons-react";
import { Autocomplete, Menu, MenuItem, useFilter } from "react-aria-components";
import { useReducedMotion } from "motion/react";

export type CommandItem = { id: string; label: string; icon?: ReactNode };

export type CommandSearchProps = {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	items: CommandItem[];
	onAction: (id: string) => void;
	hideLauncher?: boolean;
	reduceMotion?: boolean;
};

export function CommandSearch({ open, onOpenChange, items, onAction, hideLauncher = false, reduceMotion }: CommandSearchProps) {
	const setOpen = onOpenChange;

	const [query, setQuery] = useState("");

	const systemReduced = useReducedMotion();

	const reduced = reduceMotion ?? Boolean(systemReduced);

	const { contains } = useFilter({ sensitivity: "base" });

	useEffect(() => {
		const handler = (event: KeyboardEvent) => {
			if ((event.ctrlKey || event.metaKey) && event.key === "k") {
				event.preventDefault();
				setOpen(!open);
				setQuery("");
			}
		};

		window.addEventListener("keydown", handler);

		return () => window.removeEventListener("keydown", handler);
	}, [setOpen, open]);

	return (
		<>
			{!hideLauncher && (
				<Button variant='secondary' className='w-full justify-start' onPress={() => setOpen(true)}>
					<IconSearch size={18} />
					Search pages and resources
					<span className='text-muted ml-auto flex items-center gap-1 text-xs'>
						<Kbd>
							<Kbd.Abbr keyValue='command' />
							<Kbd.Content>K</Kbd.Content>
						</Kbd>
						/
						<Kbd>
							<Kbd.Content>Ctrl</Kbd.Content>
							<Kbd.Content>K</Kbd.Content>
						</Kbd>
					</span>
				</Button>
			)}
			<Modal.Backdrop
				data-motion={reduced ? "reduced" : "enabled"}
				isOpen={open}
				onOpenChange={(value) => {
					setOpen(value);
					if (!value) setQuery("");
				}}
			>
				<Modal.Container placement='top' size='lg' className='pt-[15vh]'>
					<Modal.Dialog className='border-border bg-surface max-h-[70dvh] w-[min(576px,calc(100vw-32px))] max-w-xl gap-0 overflow-hidden rounded-2xl border p-0' aria-label='Search pages and resources'>
						<Modal.Heading className='sr-only'>Search pages and resources</Modal.Heading>
						<p className='text-muted m-0 px-4 pt-2.5 text-xs leading-5'>Pages and resources</p>
						<Autocomplete inputValue={query} onInputChange={setQuery} filter={contains}>
							<SearchField aria-label='Search pages and resources' variant='secondary' autoFocus className='border-separator border-b px-2'>
								<SearchField.Group className='rounded-none border-0 bg-transparent shadow-none focus-within:ring-0 data-[focus-within=true]:ring-0'>
									<SearchField.Input
										className='h-11 bg-transparent p-2 text-sm'
										placeholder='Search pages and resources…'
										onKeyDownCapture={(event) => {
											if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) event.stopPropagation();
										}}
									/>
									<SearchField.ClearButton aria-label='Clear search' className='bg-transparent' />
								</SearchField.Group>
							</SearchField>
							<div className='overflow-y-auto px-2 pt-1 pb-2'>
								<p className='text-muted m-0 p-2 text-xs leading-4'>Jump to</p>
								<Menu
									aria-label='Search results'
									className='p-0 outline-none'
									onAction={(key) => {
										onAction(String(key));
										setOpen(false);
										setQuery("");
									}}
									renderEmptyState={() => <p className='p-3 text-sm text-muted'>No matching pages or resources.</p>}
								>
									{items.map((item) => (
										<MenuItem key={item.id} id={item.id} textValue={item.label} className='data-[focused]:bg-default [&_svg]:text-muted flex h-9 min-h-9 cursor-pointer items-center gap-2.5 rounded-lg p-2 text-sm outline-none [&_svg]:shrink-0'>
											{item.icon}
											<span>{item.label}</span>
											<span className='ml-auto text-xs text-muted'>Jump to</span>
										</MenuItem>
									))}
								</Menu>
							</div>
						</Autocomplete>
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>
		</>
	);
}
