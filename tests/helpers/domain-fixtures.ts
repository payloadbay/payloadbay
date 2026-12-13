import type { Client, PoolClient } from "pg";

export async function seedScope(db: Client | PoolClient) {
	const installation = (await db.query("INSERT INTO payloadbay.installation DEFAULT VALUES RETURNING id")).rows[0].id;
	await db.query("INSERT INTO payloadbay.admission(installation_id,user_id) VALUES($1,$2)", [installation, "fixture-owner"]);
	const organization = (await db.query("INSERT INTO payloadbay.organization(installation_id,name,slug,owner_user_id) VALUES($1,'Fixture organization','fixture','fixture-owner') RETURNING id", [installation])).rows[0].id;
	const workspace = (await db.query("INSERT INTO payloadbay.workspace(installation_id,organization_id,name,slug,owner_user_id) VALUES($1,$2,'Fixture','fixture','fixture-owner') RETURNING id", [installation, organization])).rows[0].id;
	const project = (await db.query("INSERT INTO payloadbay.project(workspace_id,name,slug,owner_user_id) VALUES($1,'Fixture','fixture','fixture-owner') RETURNING id", [workspace])).rows[0].id;
	const endpoint = (await db.query("INSERT INTO payloadbay.endpoint(project_id,name,slug,ingress_key) VALUES($1,'Fixture','fixture',gen_random_uuid()::text) RETURNING id", [project])).rows[0].id;

	const revision = async (stage: string) => (await db.query("INSERT INTO payloadbay.stage_revision(stage,body,body_digest,sdk_version,bundle,bundle_digest,source_map) VALUES($1,'return ctx.complete();','fixture','1','fixture','fixture','{}') RETURNING id", [stage])).rows[0].id;

	const publication = (await db.query("INSERT INTO payloadbay.publication(endpoint_id,ingress_revision_id,processing_revision_id,dependency_digest,created_by) VALUES($1,$2,$3,'fixture','fixture-owner') RETURNING id", [endpoint, await revision("ingress"), await revision("processing")])).rows[0].id;
	await db.query("UPDATE payloadbay.endpoint SET active_publication_id=$1 WHERE id=$2", [publication, endpoint]);

	return {
		installation,
		organization,
		workspace,
		project,
		endpoint,
		publication,
	};
}

export async function seedEvent(db: Client | PoolClient, scope: { endpoint: string; publication: string }) {
	return (await db.query("INSERT INTO payloadbay.event(endpoint_id,publication_id,original_body,headers,content_type,accepted_body) VALUES($1,$2,$3,'{}','application/octet-stream',$3) RETURNING id", [scope.endpoint, scope.publication, Buffer.from([0, 255, 42])])).rows[0].id as string;
}

/** Historical migration fixtures deliberately retain the pre-organization schema. */
export async function seedLegacyScope(db: Client | PoolClient) {
	const installation = (await db.query("INSERT INTO payloadbay.installation DEFAULT VALUES RETURNING id")).rows[0].id;
	await db.query("INSERT INTO payloadbay.admission(installation_id,user_id) VALUES($1,$2)", [installation, "fixture-owner"]);
	const workspace = (await db.query("INSERT INTO payloadbay.workspace(installation_id,name,slug,owner_user_id) VALUES($1,'Fixture','fixture','fixture-owner') RETURNING id", [installation])).rows[0].id;
	const project = (await db.query("INSERT INTO payloadbay.project(workspace_id,name,slug,owner_user_id) VALUES($1,'Fixture','fixture','fixture-owner') RETURNING id", [workspace])).rows[0].id;
	const endpoint = (await db.query("INSERT INTO payloadbay.endpoint(project_id,name,slug,ingress_key) VALUES($1,'Fixture','fixture',gen_random_uuid()::text) RETURNING id", [project])).rows[0].id;

	const revision = async (stage: string) => (await db.query("INSERT INTO payloadbay.stage_revision(stage,body,body_digest,sdk_version,bundle,bundle_digest,source_map) VALUES($1,'return ctx.complete();','fixture','1','fixture','fixture','{}') RETURNING id", [stage])).rows[0].id;

	const publication = (await db.query("INSERT INTO payloadbay.publication(endpoint_id,ingress_revision_id,processing_revision_id,dependency_digest,created_by) VALUES($1,$2,$3,'fixture','fixture-owner') RETURNING id", [endpoint, await revision("ingress"), await revision("processing")])).rows[0].id;
	await db.query("UPDATE payloadbay.endpoint SET active_publication_id=$1 WHERE id=$2", [publication, endpoint]);

	return {
		installation,
		workspace,
		project,
		endpoint,
		publication,
	};
}

/**
 * Every route delivers through a target group. Gives a seeded route a group with one healthy HTTP target that answers
 * 200, and returns how many deliveries it received. Close it when the test ends.
 */
export async function seedReceiver(db: Client | PoolClient, scope: { project: string; endpoint: string }) {
	const { createServer } = await import("node:http");
	let received = 0;
	const server = createServer((request, response) => {
		request.resume();
		request.on("end", () => {
			if (request.url === "/hook") received++;
			response.writeHead(200).end("ok");
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address() as { port: number };
	const base = "http://127.0.0.1:" + port;
	const group = (await db.query("INSERT INTO payloadbay.target_group(project_id,name) VALUES($1,'Fixture receivers') RETURNING id", [scope.project])).rows[0].id as string;
	await db.query("INSERT INTO payloadbay.target(group_id,name,position,delivery_url,health_url,healthy) VALUES($1,'receiver',1,$2,$3,true)", [group, base + "/hook", base + "/health"]);
	await db.query("UPDATE payloadbay.endpoint SET forward_group_id=$1 WHERE id=$2", [group, scope.endpoint]);

	return {
		groupId: group,
		received: () => received,
		close: () => new Promise<void>((resolve) => server.close(() => resolve())),
	};
}
