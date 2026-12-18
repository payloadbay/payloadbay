"use client";

import { useEffect } from "react";
import { Toast, toast } from "@heroui/react";

export function ToastHost() {
	return <Toast.Provider placement='bottom' className='bottom-[calc(var(--toast-offset,1rem)+env(safe-area-inset-bottom,0px))]' />;
}

export function useFeedbackToast(error: string, success: string = "", titles: { error?: string; success?: string } = {}) {
	const errorTitle = titles.error ?? "Request failed";
	const successTitle = titles.success ?? "Success";

	useEffect(() => {
		if (!error) return;
		const id = toast.danger(errorTitle, { description: error, timeout: 8000 });

		return () => toast.close(id);
	}, [error, errorTitle]);

	useEffect(() => {
		if (!success) return;
		const id = toast.success(successTitle, { description: success, timeout: 5000 });

		return () => toast.close(id);
	}, [success, successTitle]);
}

type ToastAction = { label: string; onPress: () => void };

/**
 * Action feedback, per the messages table in docs/contributing/ui-ux-rules.md:
 * results the page doesn't show, reversible actions (Undo) and failures
 * (Try again). Field errors stay under their field instead.
 */
export const notify = {
	/** A finished action whose result isn't visible on screen. Pass `undo` when it can be reversed. */
	done(title: string, options: { description?: string; undo?: () => void; action?: ToastAction } = {}) {
		const action = options.undo ? { label: "Undo", onPress: options.undo } : options.action;

		const id = toast.success(title, {
			description: options.description,
			timeout: action ? 8000 : 4000,
			actionProps: action
				? {
						children: action.label,
						onPress: () => {
							toast.close(id);
							action.onPress();
						},
						size: "sm",
						variant: "secondary",
					}
				: undefined,
		});

		return id;
	},

	/** A failed action: what failed, and Try again when retrying can help. */
	failed(title: string, options: { description?: string; retry?: () => void } = {}) {
		const { retry } = options;
		const id = toast.danger(title, {
			description: options.description,
			timeout: 10000,
			actionProps: retry
				? {
						children: "Try again",
						onPress: () => {
							toast.close(id);
							retry();
						},
						size: "sm",
						variant: "secondary",
					}
				: undefined,
		});

		return id;
	},
};
