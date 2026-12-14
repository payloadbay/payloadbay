"use client";

import { use } from "react";
import { ScopeSecrets } from "@components/scope-secrets";

export default function SecretsPage({ params }: { params: Promise<{ projectId: string }> }) {
	const { projectId } = use(params);

	return <ScopeSecrets scope={{ type: "project", id: projectId }} />;
}
