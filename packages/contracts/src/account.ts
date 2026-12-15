import { z } from "zod";

/** Shown wherever a deleted person's name would be; their work stays under an opaque ID. */
export const deletedUserName = "Deleted user";

export const accountDeletionCheckSchema = z.object({
	/** Deleting needs a sign-in from the last 10 minutes. */
	signedInRecently: z.boolean(),
	/** Places this person is the only owner of. The account can't be deleted while there are any. */
	blockedBy: z.array(z.object({ type: z.enum(["instance", "organization"]), id: z.uuid(), name: z.string().nullable() })),
	/** Active organization, workspace and project keys this person created; they are revoked with the account. */
	apiKeys: z.array(z.object({ id: z.uuid(), name: z.string(), scope: z.object({ type: z.enum(["organization", "workspace", "project"]), id: z.uuid(), name: z.string() }) })),
	/** Cranes this person connected; they act with this person's access and are disconnected with the account. */
	cranes: z.array(z.object({ id: z.uuid(), name: z.string().nullable(), project: z.object({ id: z.uuid(), name: z.string() }) })),
});

export type AccountDeletionCheck = z.infer<typeof accountDeletionCheckSchema>;
