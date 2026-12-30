import type { Pool } from "pg";
import { readJson } from "@api/handler";
import { protectedRoute } from "@api/protected";
import { licenseInput } from "@contracts/editions";
import { readLicense, removeLicense, saveLicense } from "@domain/ee/licensing";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";

async function installationId(pool: Pool): Promise<string> {
	return (await pool.query("SELECT id FROM payloadbay.installation WHERE singleton AND bootstrap_state='complete'")).rows[0].id;
}

export async function GET(request: Request) {
	return protectedRoute(request, async ({ pool }, actor) => readLicense(pool, actor, await installationId(pool)));
}

export async function PUT(request: Request) {
	return protectedRoute(request, async ({ pool }, actor) => saveLicense(pool, actor, await installationId(pool), await readJson(request, licenseInput)));
}

export async function DELETE(request: Request) {
	return protectedRoute(request, async ({ pool }, actor) => removeLicense(pool, actor, await installationId(pool)));
}
