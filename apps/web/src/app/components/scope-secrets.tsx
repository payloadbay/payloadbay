"use client";

import { useRef } from "react";
import { Button } from "@heroui/react";
import { IconFileImport, IconPlus } from "@tabler/icons-react";
import { SecretBindings, type SecretBindingsHandle } from "@components/secret-bindings";
import { useDashboard } from "@components/shell/dashboard-context";
import { Page } from "@components/ui/page-header";
import { NoAccessState } from "@components/ui/page-state";

type SecretScope = { type: "organization" | "workspace" | "project"; id: string };

/**
 * Every secret stored in one organization, workspace or project, with the routes that read it. Rotating or
 * deleting a key shared by several routes starts here instead of route by route.
 */
export function ScopeSecrets({ scope }: { scope: SecretScope }) {
	const { organizations, workspaces, projects } = useDashboard();

	const secrets = useRef<SecretBindingsHandle>(null);

	const owner = (scope.type === "organization" ? organizations : scope.type === "workspace" ? workspaces : projects).find((item) => item.id === scope.id);
	const permissions = owner?.permissions ?? [];
	const canManage = permissions.includes("secrets.manage");
	const canUse = permissions.includes("secrets.use");
	const description = `Values scripts read as ctx.secrets.NAME, stored in ${owner?.name ?? "this " + scope.type}. Routes below it can use them.`;

	if (!canManage && !canUse)
		return (
			<Page title='Secrets' description={description}>
				<NoAccessState title="You can't see these secrets" description={`This needs the Use secrets or Manage secrets permission in ${owner?.name ?? "this " + scope.type}. Ask an admin to grant it.`} />
			</Page>
		);

	return (
		<Page
			title='Secrets'
			description={description}
			actions={
				canManage && (
					<>
						<Button variant='secondary' onPress={() => secrets.current?.openImport()}>
							<IconFileImport size={18} aria-hidden='true' />
							Import .env
						</Button>
						<Button onPress={() => secrets.current?.openCreate()}>
							<IconPlus size={18} aria-hidden='true' />
							New secret
						</Button>
					</>
				)
			}
		>
			<SecretBindings ref={secrets} store scope={scope} bindings={{}} onChange={() => undefined} canUse={canUse} canManage={canManage} disabled={false} />
		</Page>
	);
}
