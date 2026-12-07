"use client";

import { use } from "react";
import { MemberManager } from "@components/member-manager";
import { useDashboard } from "@components/shell/dashboard-context";
import { Page } from "@components/ui/page-header";
import { ErrorState, NoAccessState } from "@components/ui/page-state";

export default function ProjectMembersPage({ params }: { params: Promise<{ projectId: string }> }) {
	const { projectId } = use(params);

	const { projects } = useDashboard();

	const project = projects.find((project) => project.id === projectId);
	if (!project) return <ErrorState title='Project unavailable.' description='It may have been removed, or you may no longer have access to it.' />;
	if (!project.permissions.includes("members.manage"))
		return (
			<Page title='Members'>
				<NoAccessState title='You do not have permission to manage project members.' description={`Ask an owner or admin of ${project.name} for access.`} />
			</Page>
		);

	return <MemberManager scope={{ type: "project", id: projectId }} held={project.permissions} />;
}
