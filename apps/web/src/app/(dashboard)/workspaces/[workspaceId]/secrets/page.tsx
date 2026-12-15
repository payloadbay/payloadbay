"use client";

import { use } from "react";
import { ScopeSecrets } from "@components/scope-secrets";

export default function SecretsPage({ params }: { params: Promise<{ workspaceId: string }> }) {
	const { workspaceId } = use(params);

	return <ScopeSecrets scope={{ type: "workspace", id: workspaceId }} />;
}
