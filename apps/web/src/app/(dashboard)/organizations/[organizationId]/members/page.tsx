"use client";

import { use } from "react";
import { MemberManager } from "@components/member-manager";
import { useDashboard } from "@components/shell/dashboard-context";
import { Page } from "@components/ui/page-header";
import { NoAccessState, NotFoundState } from "@components/ui/page-state";

export default function OrganizationMembersPage({ params }: { params: Promise<{ organizationId: string }> }) {
	const { organizationId } = use(params);

	const { organizations } = useDashboard();

	const organization = organizations.find((item) => item.id === organizationId);
	if (!organization) return <NotFoundState title='Organization not found' backHref='/' backLabel='Back to overview' />;
	if (!organization.permissions.includes("members.manage") && !organization.permissions.includes("metadata.read"))
		return (
			<Page title='Members'>
				<NoAccessState title='Members are restricted' description={`Ask an owner or admin of ${organization.name} for access.`} />
			</Page>
		);

	return <MemberManager scope={{ type: "organization", id: organizationId }} held={organization.permissions} />;
}
