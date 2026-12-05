"use client";

import { use } from "react";
import { MemberManager } from "@components/member-manager";
import { useDashboard } from "@components/shell/dashboard-context";
import { Page } from "@components/ui/page-header";
import { NoAccessState } from "@components/ui/page-state";

export default function OrganizationMembersPage({ params }: { params: Promise<{ organizationId: string }> }) {
	const { organizationId } = use(params);

	const { organizations } = useDashboard();

	const organization = organizations.find((item) => item.id === organizationId);
	if (!organization?.permissions.includes("members.manage"))
		return (
			<Page title='Organization members'>
				<NoAccessState title='Membership settings are restricted' description='You do not have access to organization membership settings.' />
			</Page>
		);

	return <MemberManager scope={{ type: "organization", id: organizationId }} held={organization.permissions} />;
}
