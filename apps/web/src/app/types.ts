import type { PlanId } from "@contracts/plans";
import type { ReactNode } from "react";
import type { Edition } from "@contracts/editions";
import type { Permission } from "@contracts/permissions";

export type AppLayoutProps = Readonly<{ children: ReactNode }>;

export type MeProfile = {
	passkeyEnrollmentRequired?: boolean;
	passkeyRequired?: boolean;
	user: { id: string; name: string; email: string };
	instanceId: string;
	permissions: Permission[];
	roles: Record<string, Permission[]>;
	/** The active edition of this instance. */
	edition: Edition;
	/** Whether plans can be bought on this instance; older servers leave it out. */
	billing?: boolean;
	/** Whether this installation can run scripts; older servers leave it out. */
	scripts?: "enabled" | "disabled";
};

/** What the organization of a place can use; a plan replaces the license of the instance as the reason. */
export type PlaceEdition = { edition?: Edition; plan?: PlanId | null };

export type OrganizationSummary = PlaceEdition & {
	id: string;
	name: string;
	slug: string;
	installation_id: string;
	permissions: Permission[];
};

export type WorkspaceSummary = PlaceEdition & {
	organization_id: string;
	id: string;
	name: string;
	slug: string;
	installation_id: string;
	permissions: Permission[];
};

export type ProjectSummary = PlaceEdition & {
	id: string;
	name: string;
	slug: string;
	workspace_id: string;
	organization_id: string;
	/** An active notification rule covers it: its own or its workspace's. Only in project lists. */
	has_alert_rule?: boolean;
	permissions: Permission[];
};

export type TrafficSnapshot = {
	totals: Record<string, number>;
	series: {
		hour: string;
		ingress: number;
		accepted: number;
		rejected: number;
		deliveries: number;
		executions: number;
		responded?: number;
		errored?: number;
		delivered?: number;
		failed?: number;
	}[];
	/** The latest events with the status the Events page shows. */
	recent: {
		id: string;
		event_id: string;
		status: string;
		delivery_attempts: number;
		created_at: string;
		endpoint_name: string;
		project_id: string;
		project_name: string;
		endpoint_id: string;
	}[];
};
