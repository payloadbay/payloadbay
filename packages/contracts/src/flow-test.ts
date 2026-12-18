import { z } from "zod";
import { flowDefinition, flowLimits, httpMethods, messageChannels } from "./flow.ts";

/** A request to test with that never arrived at the route, such as the editor's example. Its signature isn't checked. */
const exampleRequest = z
	.object({
		method: z.enum(httpMethods),
		contentType: z.string().min(1).max(256),
		headers: z.record(z.string().max(256), z.string().max(8192)),
		body: z.string().max(1048576),
	})
	.strict();

/** Runs a flow on one request without delivering anything: a stored event of the route, or an example. */
export const flowTestInput = z
	.object({
		/** The flow to run; leave it out to run a published version. */
		definition: flowDefinition.optional(),
		publicationId: z.uuid().optional(),
		eventId: z.uuid().optional(),
		example: exampleRequest.optional(),
	})
	.strict()
	.refine((value) => Boolean(value.definition) !== Boolean(value.publicationId), "Send a flow or the id of a published version")
	.refine((value) => Boolean(value.eventId) !== Boolean(value.example), "Send an event id or an example request");

export type FlowTestInput = z.infer<typeof flowTestInput>;

export type FlowTestStep = {
	nodeId: string;
	/** How the node ended: the way it took (`next`, `yes`, `verified`, ...), what it did (`accept`, `send`, ...), `setup` or `error`. */
	outcome: string;
	/** The fields a Set fields or Code node added to `data`. */
	data?: Record<string, unknown>;
	/** The added fields were too large to show. */
	large?: boolean;
	/** Why the node stopped, for `error`. */
	message?: string;
	/** The line of a Code node the error comes from. */
	line?: number;
	/** What a Code node wrote with `log` or `console`. */
	logs?: { level: string; message: string; data?: unknown }[];
};

export type FlowTestResult = {
	steps: FlowTestStep[];
	/** What the sender gets. */
	answer: { status: number; contentType: string; body: string } | null;
	/** What would be delivered; nothing is sent in a test. Null when the path ends without a delivery. */
	delivery: {
		body: string;
		contentType: string | null;
		connection: string | null;
		targets: string[] | null;
	} | null;
	durationMs: number;
};

/** Sends one rendered message through a connection, so its author can see it arrive. */
export const flowMessageTestInput = z.object({ connection: z.uuid(), text: z.string().trim().min(1).max(flowLimits.maxTemplateLength) }).strict();

export type FlowMessageTestResult = { sent: boolean; status: number | null; message: string | null };

/** Checks a chat webhook URL before it is saved. Only Discord can be asked without posting a message. */
export const alertChannelCheckInput = z.object({ preset: z.enum(messageChannels), url: z.string().trim().min(1).max(2048) }).strict();

export type AlertChannelCheck = {
	/** `unchecked`: the URL looks right, but the service can't be asked without posting. */
	state: "ok" | "unchecked" | "failed";
	/** The webhook's name at the service. */
	name: string | null;
	message: string | null;
};

/** Sends this body to a target instead of the sample event, so its author can see what their flow would deliver arrive. */
export const targetTestInput = z
	.object({
		body: z.string().max(1048576),
		contentType: z
			.string()
			.min(1)
			.max(256)
			.regex(/^[\x20-\x7e]+$/),
	})
	.strict();

export type TargetTestInput = z.infer<typeof targetTestInput>;
