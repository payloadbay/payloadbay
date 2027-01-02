export type Body = string | Uint8Array;

export type ProviderResponse = { status: number; headers?: Record<string, string>; body: Body };

/** The event delivery sends instead of the stored one: its body and content type. */
export type DeliveredEvent = { body: Body; contentType: string };

export type EventInput = { body: Body; contentType: string; metadata?: Record<string, unknown> };

export type IngressDecision =
	| {
			kind: "accept";
			event: EventInput;
			response: ProviderResponse;
			/** Set by `setTarget`. */
			targets?: string[];
	  }
	| { kind: "reject" | "respondOnly"; response: ProviderResponse };

export type ProcessingDecision =
	| {
			kind: "complete";
			event?: DeliveredEvent;
			targets?: string[];
			connection?: string;
	  }
	| { kind: "retry"; reason: string; delayMs?: number }
	| { kind: "fail"; reason: string }
	/** Deliver nothing and delete the stored event. */
	| { kind: "discard" };

export type Log = { info(message: string, data?: Record<string, unknown>): void; warn(message: string, data?: Record<string, unknown>): void; error(message: string, data?: Record<string, unknown>): void };

export type IngressContext = {
	request: {
		body: Uint8Array;
		headers: Record<string, string>;
		contentType: string;
		method: string;
		url: string;
	};
	endpointId: string;
	receivedAt: string;
	secrets: Readonly<Record<string, string>>;
	log: Log;
	accept(value: { event: EventInput; response: ProviderResponse }): IngressDecision;
	reject(response: ProviderResponse): IngressDecision;
	respondOnly(response: ProviderResponse): IngressDecision;
	/**
	 * Deliver the accepted event only to these targets of the group, by name,
	 * instead of following the group's routing rules. Failover and retries still apply among them. A named target that
	 * does not exist or is not healthy makes the event wait; it never goes to another target.
	 */
	setTarget(...names: (string | string[])[]): void;
};

export type ProcessingContext = {
	event: {
		id: string;
		body: Uint8Array;
		originalBody: Uint8Array;
		contentType: string;
		/** The headers of the request that created the event. */
		headers: Record<string, string>;
		metadata: Record<string, unknown>;
	};
	executionId: string;
	generation: number;
	attempt: number;
	secrets: Readonly<Record<string, string>>;
	log: Log;
	/**
	 * Finish processing. On a route that delivers to a target group, the event then goes to the group; pass `event` to
	 * deliver a different body or content type than the stored event.
	 */
	complete(value?: { event?: DeliveredEvent }): ProcessingDecision;
	/**
	 * Deliver the event only to these targets of the group, by name,
	 * instead of the group's routing rules or a target the ingress script chose. Failover and retries still apply among
	 * them. A named target that does not exist or is not healthy makes the event wait; it never goes to another target.
	 */
	setTarget(...names: (string | string[])[]): void;
	retry(input: { reason: string; delayMs?: number }): ProcessingDecision;
	fail(input: { reason: string }): ProcessingDecision;
};

export type IngressMiddlewarePatch = { request?: { headers?: Record<string, string>; contentType?: string } };

export type ProcessingMiddlewarePatch = { event?: { body?: Body; contentType?: string; metadata?: Record<string, unknown> } };

export type IngressMiddlewareDecision = { kind: "continue"; patch?: IngressMiddlewarePatch } | IngressDecision;

export type ProcessingMiddlewareDecision = { kind: "continue"; patch?: ProcessingMiddlewarePatch } | ProcessingDecision;

export type IngressMiddlewareContext = IngressContext & { continue(patch?: IngressMiddlewarePatch): IngressMiddlewareDecision };

export type ProcessingMiddlewareContext = ProcessingContext & { continue(patch?: ProcessingMiddlewarePatch): ProcessingMiddlewareDecision };

export type MiddlewareDecision = IngressMiddlewareDecision | ProcessingMiddlewareDecision;

export type EmailContent = {
	subject: string;
	title: string;
	preview?: string;
	paragraphs: string[];
	code?: string;
	action?: { label: string; url: string };
	html?: string;
	text?: string;
};

export type EmailDecision = { kind: "email"; message: EmailContent };

export type NotificationDecision = EmailDecision | ProcessingDecision;

export type NotificationContext = {
	deliveryId: string;
	attempt: number;
	kind: "auth.login-code" | "auth.invitation" | "delivery.failure-threshold" | "organization.plan-usage" | "channel.test";
	message: EmailContent;
	recipient: { email: string; name?: string };
	secrets: Readonly<Record<string, string>>;
	log: Log;
	email(message: EmailContent): EmailDecision;
	complete(): ProcessingDecision;
	retry(input: { reason: string; delayMs?: number }): ProcessingDecision;
	fail(input: { reason: string }): ProcessingDecision;
};
