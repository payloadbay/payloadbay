"use client";

import { use } from "react";
import { ScopeSecrets } from "@components/scope-secrets";

export default function SecretsPage({ params }: { params: Promise<{ organizationId: string }> }) {
	const { organizationId } = use(params);

	return <ScopeSecrets scope={{ type: "organization", id: organizationId }} />;
}
