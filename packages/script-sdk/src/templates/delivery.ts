export const deliveryTemplate = {
	name: "Deliver to default destination",
	description: "Queues the event for the default destination. Payload Bay delivers it and retries failed attempts.",
	stage: "processing" as const,
	body: `	await ctx.destinations.send({
		body: ctx.event.body,
		headers: { "content-type": ctx.event.contentType },
	});

	return ctx.complete();`,
};
