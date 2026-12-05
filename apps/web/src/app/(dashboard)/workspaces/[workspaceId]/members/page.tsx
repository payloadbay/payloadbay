"use client";

import { use } from "react";
import { MemberManager } from "@components/member-manager";
import { useDashboard } from "@components/shell/dashboard-context";
import { Page } from "@components/ui/page-header";
import { NoAccessState } from "@components/ui/page-state";

export default function WorkspaceMembersPage({ params }: { params: Promise<{ workspaceId: string }> }) {
	const { workspaceId } = use(params);

	const { workspaces } = useDashboard();

	const workspace = workspaces.find((item) => item.id === workspaceId);
	if (!workspace?.permissions.includes("members.manage"))
		return (
			<Page title='Workspace members'>
				<NoAccessState title='Membership settings are restricted' description='You do not have access to workspace membership settings.' />
			</Page>
		);

	return <MemberManager scope={{ type: "workspace", id: workspaceId }} held={workspace.permissions} />;
}
