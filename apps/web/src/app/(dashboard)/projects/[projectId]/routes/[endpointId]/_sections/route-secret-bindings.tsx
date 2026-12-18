"use client";

import type { ReactNode, Ref } from "react";
import { useRouter } from "next/navigation";
import { SecretBindings, type SecretBindingsHandle } from "@components/secret-bindings";
import { notify } from "@lib/feedback";
import type { Drafts, RouteWorkspace } from "./route-types";

type RouteSecretBindingsProps = {
	ref?: Ref<SecretBindingsHandle>;
	workspace: RouteWorkspace;
	footer?: ReactNode;
	dialogsOnly?: boolean;
};

/** The route's secret table, bound to its drafts. With `dialogsOnly` it only offers New secret, as the Flow page does. */
export function RouteSecretBindings({ ref, workspace, footer, dialogsOnly = false }: RouteSecretBindingsProps) {
	const { route, drafts, can, changes, busy } = workspace;

	const router = useRouter();

	if (!drafts) return null;

	/** Secret changes go into the draft at once, like every other setting, and say plainly that they aren't live yet. */
	async function changeBindings(update: (previous: Drafts) => Drafts) {
		workspace.setDrafts(update);
		if (!(await workspace.save(true))) return;
		notify.done("Saved to the draft", {
			description: route.activePublicationId ? "Not live until you publish a new version." : "Goes live when you publish the route.",
			action: can("code.publish") ? { label: "Review and publish", onPress: () => router.push("?section=flow") } : undefined,
		});
	}

	return (
		<SecretBindings
			ref={ref}
			dialogsOnly={dialogsOnly}
			draftKeys={route.activePublicationId ? changes?.secrets : undefined}
			projectId={workspace.projectId}
			bindings={drafts.ingress.secret_bindings}
			onChange={(bindings) => void changeBindings((previous) => ({ ...previous, ingress: { ...previous.ingress, secret_bindings: bindings } }))}
			availability={{
				bindings: { ingress: drafts.ingress.secret_bindings, processing: drafts.processing.secret_bindings },
				onChange: (bindings) => void changeBindings((previous) => ({ ingress: { ...previous.ingress, secret_bindings: bindings.ingress }, processing: { ...previous.processing, secret_bindings: bindings.processing } })),
			}}
			currentEndpointId={workspace.endpointId}
			onRotated={workspace.refresh}
			canUse={can("secrets.use")}
			canManage={can("secrets.manage")}
			disabled={!can("code.edit") || busy}
			footer={footer}
		/>
	);
}
