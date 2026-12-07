"use client";

import type { ReactNode } from "react";
import { Chip, Kbd, Modal, Table } from "@heroui/react";
import { useIsMac, useSingleKeyShortcuts } from "@components/ui/use-shortcuts";

export const OPEN_SHORTCUTS_EVENT = "payloadbay:open-shortcuts";

type Row = {
	id: string;
	keys: ReactNode;
	action: string;
	singleKey?: boolean;
};

function Keys({ children }: { children: ReactNode }) {
	return <span className='flex items-center gap-1'>{children}</span>;
}

/** Every keyboard shortcut of the app, as one compact table. Opened with ? or from the account menu. */
export function ShortcutHelp({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
	const mac = useIsMac();

	const [singleKey] = useSingleKeyShortcuts();

	const rows: Row[] = [
		{
			id: "palette",
			keys: (
				<Keys>
					<Kbd>
						<Kbd.Abbr keyValue={mac ? "command" : "ctrl"} />
						<Kbd.Content>K</Kbd.Content>
					</Kbd>
				</Keys>
			),
			action: "Search or jump to",
		},
		{
			id: "number",
			keys: (
				<Keys>
					<Kbd>
						<Kbd.Abbr keyValue={mac ? "ctrl" : "alt"} />
						<Kbd.Content>1–9</Kbd.Content>
					</Kbd>
				</Keys>
			),
			action: "Pick a result in search and switchers",
		},
		{
			id: "filter",
			keys: (
				<Keys>
					<Kbd>/</Kbd>
				</Keys>
			),
			action: "Focus search on a list",
			singleKey: true,
		},
		{
			id: "help",
			keys: (
				<Keys>
					<Kbd>?</Kbd>
				</Keys>
			),
			action: "Keyboard shortcuts",
			singleKey: true,
		},
		{
			id: "arrows",
			keys: (
				<Keys>
					<Kbd>
						<Kbd.Abbr keyValue='up' />
					</Kbd>
					<Kbd>
						<Kbd.Abbr keyValue='down' />
					</Kbd>
					<Kbd>
						<Kbd.Abbr keyValue='enter' />
					</Kbd>
				</Keys>
			),
			action: "Move and open in menus",
		},
		{
			id: "backspace",
			keys: (
				<Keys>
					<Kbd>
						<Kbd.Abbr keyValue='delete' />
					</Kbd>
				</Keys>
			),
			action: "Widen an empty search",
		},
		{
			id: "escape",
			keys: (
				<Keys>
					<Kbd>
						<Kbd.Content>Esc</Kbd.Content>
					</Kbd>
				</Keys>
			),
			action: "Close",
		},
	];

	return (
		<Modal.Backdrop isOpen={open} onOpenChange={onOpenChange}>
			<Modal.Container placement='auto' size='md'>
				<Modal.Dialog aria-label='Keyboard shortcuts' className='w-full max-w-md'>
					<Modal.CloseTrigger />
					<Modal.Header>
						<Modal.Heading>Keyboard shortcuts</Modal.Heading>
					</Modal.Header>
					<Modal.Body className='p-0'>
						<Table>
							<Table.ScrollContainer>
								<Table.Content aria-label='Keyboard shortcuts' className='min-w-0'>
									<Table.Header>
										<Table.Column isRowHeader id='keys' className='w-36'>
											Keys
										</Table.Column>
										<Table.Column id='action'>Action</Table.Column>
									</Table.Header>
									<Table.Body>
										{rows.map((row) => (
											<Table.Row key={row.id} id={row.id}>
												<Table.Cell>{row.keys}</Table.Cell>
												<Table.Cell>
													<span className='flex items-center gap-2'>
														{row.action}
														{row.singleKey && !singleKey && (
															<Chip size='sm' variant='soft'>
																Off
															</Chip>
														)}
													</span>
												</Table.Cell>
											</Table.Row>
										))}
									</Table.Body>
								</Table.Content>
							</Table.ScrollContainer>
						</Table>
					</Modal.Body>
				</Modal.Dialog>
			</Modal.Container>
		</Modal.Backdrop>
	);
}
