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
		currentPeriodEnd: value.current_period_end_date ?? null,
		updatedAt: value.updated_at,
		organizationId: z.uuid().safeParse(value.metadata?.organizationId).data ?? null,
	}));

export type CreemSubscription = z.infer<typeof remoteSubscription>;

const remoteProduct = z.object({ price: z.number(), currency: z.string().length(3), tax_mode: z.string().nullish() });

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
		productId: string;
		units?: number;
		organizationId: string;
		email: string;
		successUrl: string;
	},
) {
	const checkout = await request(billing, z.object({ id: z.string().min(1), checkout_url: z.url({ protocol: /^https?$/ }) }), "/v1/checkouts", {
		product_id: input.productId,
		units: input.units,
		success_url: input.successUrl,
		customer: { email: input.email },
		metadata: { organizationId: input.organizationId },
	});
	if (!checkout) throw unavailable();

	return { id: checkout.id, url: checkout.checkout_url };
}

const remoteCheckout = z
	.object({
		status: z.string(),
		units: z.number().int().min(1).default(1),
		order: z.object({ status: z.string() }).nullish(),
	})
	.transform(({ status, units, order }) => ({ units, paid: status === "completed" && order?.status === "paid" }));

export function readCheckout(billing: BillingConfig, id: string) {
	return request(billing, remoteCheckout, "/v1/checkouts?checkout_id=" + encodeURIComponent(id));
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
export async function readPrice(billing: BillingConfig, productId: string): Promise<BillingPrice | null> {
	const key = billing.apiUrl + " " + productId;
	const known = prices.get(key);
	if (known && known.until > Date.now()) return known.price;
	const product = await request(billing, remoteProduct, "/v1/products/" + encodeURIComponent(productId)).catch(() => null);
	if (!product) return null;
	const price = { amount: product.price, currency: product.currency, taxIncluded: product.tax_mode === "inclusive" };
	prices.set(key, { price, until: Date.now() + priceLifetimeMs });

	return price;
}
