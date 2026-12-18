import { ingressPolicyUpdate, protectionTestInput } from "./ingress-policy.ts";
import { installationUpdateInput } from "./installation.ts";
import { snoozeNotificationInput } from "./notifications.ts";
import { z } from "zod";
import { craneCompletion, craneCredentialCreateInput, craneCredentialTargetsInput, craneCredentialUpdateInput } from "./crane.ts";
import { resourceInput, resourceRenameInput, tokenCreationInput, grantInput, memberRemovalInput } from "./resources.ts";
import { forwardEndpointInput, targetGroupInput, targetGroupUpdateInput, targetInput, targetUpdateInput } from "./forwarding.ts";
import { sharedVersionInput, sharedCopyInput, middlewareBindingInput, middlewareUpdateInput, middlewareOrderInput } from "./code.ts";
import { notificationChannelInput, notificationChannelUpdate, notificationChannelPreview, emailSettingsInput } from "./notification-channels.ts";
import { alertChannelCheckInput, flowMessageTestInput, flowTestInput, targetTestInput } from "./flow-test.ts";
import { alertChannelInput, alertChannelUpdateInput } from "./alert-channels.ts";
import { notificationRuleInput, notificationRuleTestInput, notificationRuleUpdateInput, notificationSubscriptionInput } from "./notifications.ts";
import { organizationSecurityInput, organizationPolicyInput } from "./organization-policy.ts";
import { savedScriptTestInput, scriptTestInput } from "./script-test.ts";
import { bootstrapInput, emailPreviewInput, draftInput, flowInput, publicationInput, activationInput, eventReplayInput, bulkReplayInput, invitationInput, onboardingInput, endpointInput, secretInput, secretImportInput, secretRotateInput, secretSwitchInput, helperImportInput, invitationAcceptInput, tokenRevokeInput, emptyCommandInput, endpointDeliveryInput } from "./http-inputs.ts";

/** The same validators used by HTTP handlers; no copied documentation shapes. */
export const apiRequestSchemas: Record<string, z.ZodType> = {
	"post /api/v1/crane/deliveries/{deliveryId}/complete": craneCompletion,
	"post /api/v1/projects/{projectId}/crane-credentials": craneCredentialCreateInput,
	"patch /api/v1/crane-credentials/{credentialId}": craneCredentialUpdateInput,
	"post /api/v1/crane-credentials/{credentialId}/targets": craneCredentialTargetsInput,
	"put /api/v1/organizations/{organizationId}/protection": ingressPolicyUpdate,
	"put /api/v1/workspaces/{workspaceId}/protection": ingressPolicyUpdate,
	"put /api/v1/projects/{projectId}/protection": ingressPolicyUpdate,
	"post /api/v1/organizations/{organizationId}/protection/test": protectionTestInput,
	"post /api/v1/workspaces/{workspaceId}/protection/test": protectionTestInput,
	"post /api/v1/projects/{projectId}/protection/test": protectionTestInput,
	"post /api/v1/endpoints/{endpointId}/protection/test": protectionTestInput,
	"post /api/v1/bootstrap": bootstrapInput,
	"put /api/v1/endpoints/{endpointId}/protection": ingressPolicyUpdate,
	"put /api/v1/installation/settings": installationUpdateInput,
	"post /api/v1/notifications/{incidentId}/snooze": snoozeNotificationInput,
	"post /api/v1/email-settings/preview": emailPreviewInput,
	"put /api/v1/email-settings": emailSettingsInput,
	"patch /api/v1/endpoints/{endpointId}/drafts/{stage}": draftInput,
	"put /api/v1/endpoints/{endpointId}/flow": flowInput,
	"post /api/v1/endpoints/{endpointId}/flow/test": flowTestInput,
	"post /api/v1/endpoints/{endpointId}/flow/message-test": flowMessageTestInput,
	"post /api/v1/endpoints/{endpointId}/publications": publicationInput,
	"patch /api/v1/endpoints/{endpointId}/publications": activationInput,
	"patch /api/v1/endpoints/{endpointId}": endpointDeliveryInput,
	"post /api/v1/endpoints/{endpointId}/pause": emptyCommandInput,
	"post /api/v1/endpoints/{endpointId}/resume": emptyCommandInput,
	"post /api/v1/endpoints/{endpointId}/test": scriptTestInput,
	"post /api/v1/endpoints/{endpointId}/tests": savedScriptTestInput,
	"put /api/v1/endpoints/{endpointId}/tests/{testId}": savedScriptTestInput,
	"post /api/v1/events/{eventId}/replay": eventReplayInput,
	"post /api/v1/events/replay": bulkReplayInput,
	"post /api/v1/invitations": invitationInput,
	"post /api/v1/invitations/accept": invitationAcceptInput,
	"put /api/v1/members": grantInput,
	"delete /api/v1/members": memberRemovalInput,
	"patch /api/v1/organizations/{organizationId}": resourceRenameInput,
	"patch /api/v1/workspaces/{workspaceId}": resourceRenameInput,
	"patch /api/v1/projects/{projectId}": resourceRenameInput,
	"post /api/v1/middleware": middlewareBindingInput,
	"patch /api/v1/middleware/{bindingId}": middlewareUpdateInput,
	"post /api/v1/middleware/reorder": middlewareOrderInput,
	"post /api/v1/notification-channels": notificationChannelInput,
	"patch /api/v1/notification-channels/{channelId}": notificationChannelUpdate,
	"post /api/v1/notification-channels/preview": notificationChannelPreview,
	"patch /api/v1/alert-channels/{alertChannelId}": alertChannelUpdateInput,
	"patch /api/v1/notification-rules/{ruleId}": notificationRuleUpdateInput,
	"put /api/v1/notification-rules/{ruleId}/subscription": notificationSubscriptionInput,
	"post /api/v1/onboarding": onboardingInput,
	"post /api/v1/organizations": resourceInput,
	"put /api/v1/organizations/{organizationId}/security": organizationSecurityInput,
	"put /api/v1/organizations/{organizationId}/policy": organizationPolicyInput.omit({ organizationId: true }),
	"post /api/v1/projects/{projectId}/target-groups": targetGroupInput,
	"post /api/v1/projects/{projectId}/forward-endpoints": forwardEndpointInput,
	"patch /api/v1/target-groups/{groupId}": targetGroupUpdateInput,
	"post /api/v1/target-groups/{groupId}/targets": targetInput,
	"patch /api/v1/targets/{targetId}": targetUpdateInput,
	"post /api/v1/projects/{projectId}/endpoints": endpointInput,
	"post /api/v1/projects/{projectId}/alert-channels": alertChannelInput,
	"post /api/v1/projects/{projectId}/alert-channels/check": alertChannelCheckInput,
	"post /api/v1/targets/{targetId}/test": targetTestInput,
	"post /api/v1/projects/{projectId}/notification-rules/test": notificationRuleTestInput,
	"post /api/v1/projects/{projectId}/notification-rules": notificationRuleInput,
	"post /api/v1/projects": resourceInput,
	"post /api/v1/secrets": secretInput,
	"post /api/v1/secrets/import": secretImportInput,
	"post /api/v1/secrets/{secretId}/rotate": secretRotateInput,
	"post /api/v1/secrets/{secretId}/switch": secretSwitchInput,
	"post /api/v1/shared-code": sharedVersionInput,
	"post /api/v1/shared-code/{revisionId}/copy": sharedCopyInput,
	"post /api/v1/shared-code/{revisionId}/import": helperImportInput,
	"post /api/v1/tokens": tokenCreationInput,
	"delete /api/v1/tokens": tokenRevokeInput,
	"post /api/v1/workspaces": resourceInput,
	"post /api/v1/workspaces/{workspaceId}/alert-channels": alertChannelInput,
	"post /api/v1/workspaces/{workspaceId}/notification-rules/test": notificationRuleTestInput,
	"post /api/v1/workspaces/{workspaceId}/notification-rules": notificationRuleInput,
};

export const versionedOperations = new Set(["delete /api/v1/endpoints/{endpointId}", "patch /api/v1/endpoints/{endpointId}", "patch /api/v1/endpoints/{endpointId}/drafts/{stage}", "put /api/v1/endpoints/{endpointId}/flow", "post /api/v1/endpoints/{endpointId}/pause", "post /api/v1/endpoints/{endpointId}/resume", "patch /api/v1/middleware/{bindingId}", "patch /api/v1/notification-rules/{ruleId}"]);
