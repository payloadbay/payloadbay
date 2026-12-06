"use client";

import type { ReactNode } from "react";
import { Button, Toolbar } from "@heroui/react";
import { AnimatePresence, motion } from "motion/react";

export interface ActionBarProps {
	count: number;
	children: ReactNode;
	onClear: () => void;
	label?: string;
}

export function ActionBar({ count, children, onClear, label = "Selection actions" }: ActionBarProps) {
	return (
		<div className='pointer-events-none fixed inset-x-0 bottom-[max(20px,env(safe-area-inset-bottom))] z-30 flex justify-center'>
			<AnimatePresence>
				{count > 0 && (
					<motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 8 }} transition={{ type: "spring", bounce: 0, duration: 0.3 }}>
						<Toolbar aria-label={label} className='border-border bg-overlay shadow-overlay pointer-events-auto flex max-w-[calc(100vw-32px)] flex-wrap items-center gap-3 rounded-2xl border px-3 py-2'>
							<span className='text-sm font-medium whitespace-nowrap'>{count} selected</span>
							<div className='flex flex-1 flex-wrap items-center gap-1'>{children}</div>
							<Button size='sm' variant='ghost' aria-label='Clear selection' onPress={onClear}>
								Clear
							</Button>
						</Toolbar>
					</motion.div>
				)}
			</AnimatePresence>
		</div>
	);
}
