import { z } from "zod";
import type { BillingPrice, PaidPlanId } from "../../contracts/src/billing.ts";
import { AppError } from "../../contracts/src/errors.ts";
import type { BillingConfig } from "./config.ts";

/** Creem sends related records either whole or as their id. */
const reference = z.union([z.string(), z.looseObject({ id: z.string() })]).transform((value) => (typeof value === "string" ? { id: value } : value));

const remoteSubscription = z
	.object({
		id: z.string().min(1),
		product: reference,
		customer: reference,
		status: z.string(),
		current_period_start_date: z.coerce.date().nullish(),
		current_period_end_date: z.coerce.date().nullish(),
		updated_at: z.coerce.date(),
		metadata: z.record(z.string(), z.unknown()).nullish(),
	})
	.transform((value) => ({
		id: value.id,
		productId: value.product.id,
		customerId: value.customer.id,
		customerEmail: "email" in value.customer && typeof value.customer.email === "string" ? value.customer.email : null,
		status: value.status,
		currentPeriodStart: value.current_period_start_date ?? null,
		currentPeriodEnd: value.current_period_end_date ?? null,
		updatedAt: value.updated_at,
		organizationId: z.uuid().safeParse(value.metadata?.organizationId).data ?? null,
	}));

export type CreemSubscription = z.infer<typeof remoteSubscription>;

const remoteProduct = z.object({
	price: z.number(),
	currency: z.string().length(3),
	tax_mode: z.string().nullish(),
	usage_prices: z.array(z.object({ unit_price: z.number(), settlement_mode: z.string() })).nullish(),
});

function unavailable() {
	return new AppError("billing_unavailable", 503, "Payments can't be reached right now. Try again in a few minutes.");
}

/** Null when the record doesn't exist. A refused request names no detail, because the provider's text may hold customer data. */
async function request<T>(billing: BillingConfig, schema: z.ZodType<T>, path: string, body?: unknown): Promise<T | null> {
	let response: Response;
	try {
		response = await fetch(billing.apiUrl + path, {
			method: body === undefined ? "GET" : "POST",
			headers: { "x-api-key": billing.apiKey, ...(body === undefined ? {} : { "content-type": "application/json" }) },
			body: body === undefined ? undefined : JSON.stringify(body),
			redirect: "error",
			signal: AbortSignal.timeout(15000),
		});
	} catch {
		throw unavailable();
	}

	if (response.status === 404) return null;
	if (!response.ok) {
		// A wrong key or a rate limit is our problem, not something the customer can correct.
		if (body === undefined || [401, 403, 429].includes(response.status) || response.status >= 500) throw unavailable();
		throw new AppError("billing_rejected", 409, "The payment wasn't accepted. Check the payment method and try again.");
	}

	const parsed = schema.safeParse(await response.json().catch(() => null));
	if (!parsed.success) throw unavailable();

	return parsed.data;
}

function existing<T>(value: T | null) {
	if (value === null) throw new AppError("not_found", 404, "This subscription no longer exists");

	return value;
}

export function readSubscription(billing: BillingConfig, id: string) {
	return request(billing, remoteSubscription, "/v1/subscriptions?subscription_id=" + encodeURIComponent(id));
}

export async function createCheckout(
	billing: BillingConfig,
	input: {
		plan: PaidPlanId;
		organizationId: string;
		email: string;
		successUrl: string;
	},
) {
	const checkout = await request(billing, z.object({ checkout_url: z.url({ protocol: /^https?$/ }) }), "/v1/checkouts", {
		product_id: billing.products[input.plan],
		success_url: input.successUrl,
		customer: { email: input.email },
		metadata: { organizationId: input.organizationId },
	});
	if (!checkout) throw unavailable();

	return checkout.checkout_url;
}

/** `charge` collects the difference for the rest of the period at once; without it the new price starts with the next period. */
export async function changeProduct(billing: BillingConfig, id: string, plan: PaidPlanId, charge: boolean) {
	existing(await request(billing, z.unknown(), `/v1/subscriptions/${encodeURIComponent(id)}/upgrade`, { product_id: billing.products[plan], update_behavior: charge ? "proration-charge-immediately" : "proration-none" }));
}

export async function cancelAtPeriodEnd(billing: BillingConfig, id: string) {
	existing(await request(billing, z.unknown(), `/v1/subscriptions/${encodeURIComponent(id)}/cancel`, { mode: "scheduled", onExecute: "cancel" }));
}

export async function resumeSubscription(billing: BillingConfig, id: string) {
	existing(await request(billing, z.unknown(), `/v1/subscriptions/${encodeURIComponent(id)}/resume`, {}));
}

export async function customerPortal(billing: BillingConfig, customerId: string, subscriptionId: string) {
	return existing(await request(billing, z.object({ customer_portal_link: z.url({ protocol: /^https?$/ }) }), "/v1/customers/billing", { customer_id: customerId, subscription_id: subscriptionId })).customer_portal_link;
}

const priceLifetimeMs = 600_000;
const prices = new Map<string, { price: BillingPrice; until: number }>();

/** Prices live at the provider only, so what the page shows is what the checkout charges. */
export async function readPrice(billing: BillingConfig, plan: PaidPlanId): Promise<BillingPrice | null> {
	const key = billing.apiUrl + " " + billing.products[plan];
	const known = prices.get(key);
	if (known && known.until > Date.now()) return known.price;
	const product = await request(billing, remoteProduct, "/v1/products/" + encodeURIComponent(billing.products[plan])).catch(() => null);
	if (!product) return null;
	const price = {
		amount: product.price,
		currency: product.currency,
		taxIncluded: product.tax_mode === "inclusive",
		extraEvent: product.usage_prices?.find((item) => item.settlement_mode === "postpaid")?.unit_price ?? null,
	};
	prices.set(key, { price, until: Date.now() + priceLifetimeMs });

	return price;
}

/** The name the provider's meter listens to. It adds up `count`. */
const extraEventsName = "extra_events";

/** False when the provider stored the report but no meter counts it. */
export async function reportUsage(
	billing: BillingConfig,
	usage: {
		id: string;
		customerId: string;
		subscriptionId: string;
		at: Date;
		count: number;
	}[],
) {
	const answer = await request(billing, z.looseObject({ warnings: z.array(z.unknown()).nullish() }), "/v1/events/ingest", {
		events: usage.map((item) => ({
			name: extraEventsName,
			event_id: item.id,
			customer_id: item.customerId,
			timestamp: item.at.toISOString(),
			// One customer can pay for several organizations; this keeps their usage apart.
			properties: { count: item.count, subscription_id: item.subscriptionId },
		})),
	});
	if (!answer) throw unavailable();

	return !answer.warnings?.length;
}
