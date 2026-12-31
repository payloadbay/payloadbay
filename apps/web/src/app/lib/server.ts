import { resolveInstallationConfiguration } from "@domain/installation-configuration";
import "server-only";
import { readServerConfig } from "@domain/config";
import { database } from "@domain/db";
import { createAuth } from "@domain/auth-runtime";

let services: ReturnType<typeof initialize> | undefined;

function initialize() {
	const config = readServerConfig(process.env);
	const pool = database(config.databaseUrl);

	// Incoming webhooks have their own connections, so a busy dashboard can't keep them from being accepted.
	const intakePool = database(config.databaseUrl, { max: 8 });

	return {
		config,
		pool,
		intakePool,
		identity: createAuth(pool, config),
	};
}

export function getServices() {
	return (services ??= initialize());
}

let configuredIdentity: { version: number; identity: ReturnType<typeof createAuth> } | undefined;
let authenticationRefresh: Promise<ReturnType<typeof getServices>> | undefined;

/** Resolve the current database policy for every request; bootstrap credentials stay deployment-owned. */
export async function getConfiguredServices() {
	if (authenticationRefresh) return authenticationRefresh;
	authenticationRefresh = (async () => {
		const base = getServices();
		const { config, version } = await resolveInstallationConfiguration(base.intakePool, base.config);
		if (!configuredIdentity || configuredIdentity.version !== version) {
			configuredIdentity = { version, identity: createAuth(base.pool, config, base.identity.databasePool) };
		}

		return {
			pool: base.pool,
			intakePool: base.intakePool,
			config,
			identity: configuredIdentity.identity,
		};
	})();
	try {
		return await authenticationRefresh;
	} finally {
		authenticationRefresh = undefined;
	}
}
