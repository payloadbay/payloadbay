"use client";

import { use } from "react";
import { Alert } from "@heroui/react";
import { MemberManager } from "@components/member-manager";
import { useDashboard } from "@components/shell/dashboard-context";

function UnavailableAlert({ message }: { message: string }) {
	return (
		<Alert status='danger' role='alert'>
			<Alert.Indicator />
			<Alert.Content>
				<Alert.Description>{message}</Alert.Description>
			</Alert.Content>
		</Alert>
	);
}

export default function ProjectMembersPage({ params }: { params: Promise<{ projectId: string }> }) {
	const { projectId } = use(params);

	const { projects } = useDashboard();

	const project = projects.find((project) => project.id === projectId);
	if (!project) return <UnavailableAlert message='Project unavailable.' />;
	if (!project.permissions.includes("members.manage")) return <UnavailableAlert message='You do not have permission to manage project members.' />;

	return <MemberManager scope={{ type: "project", id: projectId }} held={project.permissions} />;
}
