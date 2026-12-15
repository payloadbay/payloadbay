export const permissions = [
	"metadata.read",
	"payload.read",
	"events.replay",
	"endpoints.pause",
	"endpoints.configure",
	"destinations.configure",
	"code.read",
	"code.edit",
	"code.publish",
	"code.test",
	"code.test.effects",
	"secrets.manage",
	"secrets.use",
	"members.manage",
	"members.admit",
	"ownership.transfer",
	"audit.read",
	"settings.manage",
	"jobs.read",
	"jobs.manage",
	"organizations.create",
	"workspaces.create",
	"projects.create",
	"tokens.manage",
	"notifications.read",
	"notifications.rules.manage",
] as const;

export type Permission = (typeof permissions)[number];

/** Plain names for permissions, used by the dashboard and in error messages. */
export const permissionLabels: Record<Permission, string> = {
	"metadata.read": "View events and configuration",
	"payload.read": "Read event payloads",
	"events.replay": "Replay events",
	"endpoints.pause": "Pause routes",
	"endpoints.configure": "Configure routes",
	"destinations.configure": "Configure destinations",
	"code.read": "Read code",
	"code.edit": "Edit code",
	"code.publish": "Publish code",
	"code.test": "Test code without effects",
	"code.test.effects": "Test code with real effects",
	"secrets.use": "Use secrets in code",
	"secrets.manage": "Manage secrets",
	"members.manage": "Manage members",
	"members.admit": "Admit people to the instance",
	"ownership.transfer": "Transfer ownership",
	"audit.read": "Read audit history",
	"settings.manage": "Manage instance settings",
	"tokens.manage": "Manage API keys",
	"organizations.create": "Create organizations",
	"workspaces.create": "Create workspaces",
	"projects.create": "Create projects",
	"notifications.read": "Read notifications",
	"notifications.rules.manage": "Manage notification rules and channels",
	"jobs.read": "Read platform jobs",
	"jobs.manage": "Manage platform jobs",
};

export type PermissionScopeType = "instance" | "organization" | "workspace" | "project";

/**
 * Where a permission has an effect. Permissions missing here work at every level. The rest only mean something
 * at the listed levels (creating a project needs a workspace or above; platform jobs and instance settings exist
 * only on the instance), so grants and keys below those levels leave them out.
 */
const permissionLevels: Partial<Record<Permission, readonly PermissionScopeType[]>> = {
	"members.admit": ["instance", "organization"],
	"organizations.create": ["instance"],
	"workspaces.create": ["instance", "organization"],
	"projects.create": ["instance", "organization", "workspace"],
	"settings.manage": ["instance"],
	"jobs.read": ["instance"],
	"jobs.manage": ["instance"],
};

export function permissionAppliesAt(permission: Permission, scopeType: PermissionScopeType) {
	return permissionLevels[permission]?.includes(scopeType) ?? true;
}
