"use client";

import { use } from "react";
import { MemberManager } from "@components/member-manager";
import { useDashboard } from "@components/shell/dashboard-context";
import { Page } from "@components/ui/page-header";
import { NoAccessState, NotFoundState } from "@components/ui/page-state";

export default function WorkspaceMembersPage({ params }: { params: Promise<{ workspaceId: string }> }) {
	const { workspaceId } = use(params);

	const { workspaces } = useDashboard();

	const workspace = workspaces.find((item) => item.id === workspaceId);
	if (!workspace) return <NotFoundState title='Workspace not found' backHref='/' backLabel='Back to overview' />;
	if (!workspace.permissions.includes("members.manage"))
		return (
			<Page title='Members'>
				<NoAccessState title='Members are restricted' description={`Ask an owner or admin of ${workspace.name} for permission to manage members.`} />
			</Page>
		);

	return <MemberManager scope={{ type: "workspace", id: workspaceId }} held={workspace.permissions} />;
}
