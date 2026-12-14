"use client";

import { use } from "react";
import { MemberManager } from "@components/member-manager";
import { useDashboard } from "@components/shell/dashboard-context";
import { Page } from "@components/ui/page-header";
import { NoAccessState, NotFoundState } from "@components/ui/page-state";

export default function ProjectMembersPage({ params }: { params: Promise<{ projectId: string }> }) {
	const { projectId } = use(params);

	const { projects } = useDashboard();

	const project = projects.find((project) => project.id === projectId);
	if (!project) return <NotFoundState title='Project not found' description='It may have been removed, or you may no longer have access to it.' backHref='/' backLabel='Back to overview' />;
	if (!project.permissions.includes("members.manage") && !project.permissions.includes("metadata.read"))
		return (
			<Page title='Members'>
				<NoAccessState title='Members are restricted' description={`Ask an owner or admin of ${project.name} for access.`} />
			</Page>
		);

	return <MemberManager scope={{ type: "project", id: projectId }} held={project.permissions} />;
}
