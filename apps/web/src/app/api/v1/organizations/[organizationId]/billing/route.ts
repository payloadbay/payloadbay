import { readJson } from "@api/handler";
import { uuid } from "@api/parameters";
import { protectedRoute } from "@api/protected";
import { billingCommand } from "@contracts/billing";
import { readBilling, runBillingCommand } from "@domain/billing";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ organizationId: string }> };

export async function GET(request: Request, { params }: Context) {
	return protectedRoute(request, async ({ pool, config }, actor) => readBilling(pool, config.billing, actor, uuid((await params).organizationId)));
}

export async function POST(request: Request, { params }: Context) {
	return protectedRoute(request, async ({ pool, config }, actor) => runBillingCommand(pool, config.billing, config.publicUrl, actor, uuid((await params).organizationId), await readJson(request, billingCommand, 4096)));
}
