import { Client, type Pool } from "pg";

type Listener = () => void;

/**
 * One Postgres `LISTEN` connection per pool, shared by every waiter in the process. A Crane stream waits for work for
 * its scope, a forwarding send waits for its result; both subscribe here by channel and key instead of polling. When
 * the connection drops, every listener is called once after it is back, so a notification sent in between is never
 * missed: listeners re-read the database instead of trusting the payload.
 */
class NotificationHub {
	private client: Client | undefined;
	private connecting: Promise<Client> | undefined;
	private readonly listeners = new Map<string, Map<string, Set<Listener>>>();
	private retry: ReturnType<typeof setTimeout> | undefined;

	constructor(private readonly connectionString: string) {}

	async subscribe(channel: string, key: string, listener: Listener) {
		let keys = this.listeners.get(channel);
		const known = Boolean(keys);
		if (!keys) {
			keys = new Map();
			this.listeners.set(channel, keys);
		}

		let set = keys.get(key);
		if (!set) {
			set = new Set();
			keys.set(key, set);
		}

		set.add(listener);
		const client = await this.connect();
		if (!known) await client.query(`LISTEN ${channel}`);

		return () => {
			set.delete(listener);
			if (!set.size) keys.delete(key);
		};
	}

	private connect() {
		if (this.client) return Promise.resolve(this.client);
		this.connecting ??= (async () => {
			const client = new Client({ connectionString: this.connectionString });
			client.on("notification", (message) => {
				for (const listener of this.listeners.get(message.channel)?.get(message.payload ?? "") ?? []) listener();
			});
			client.on("error", () => this.lost(client));
			client.on("end", () => this.lost(client));
			await client.connect();
			for (const channel of this.listeners.keys()) await client.query(`LISTEN ${channel}`);
			this.client = client;

			return client;
		})().finally(() => {
			this.connecting = undefined;
		});

		return this.connecting;
	}

	private lost(client: Client) {
		if (this.client !== client) return;
		this.client = undefined;
		client.end().catch(() => {});
		console.error("Database notifications unavailable; reconnecting");
		clearTimeout(this.retry);
		this.retry = setTimeout(() => {
			this.connect()
				.then(() => {
					for (const keys of this.listeners.values()) for (const set of keys.values()) for (const listener of set) listener();
				})
				.catch(() => this.lost(client));
		}, 1000);
		this.retry.unref();
	}
}

const hubs = new WeakMap<Pool, NotificationHub>();

/** Call `listener` whenever `pg_notify(channel, key)` commits. Channel names are fixed identifiers, never user input. */
export function subscribe(pool: Pool, channel: "payloadbay_crane" | "payloadbay_crane_result", key: string, listener: Listener) {
	let hub = hubs.get(pool);
	if (!hub) {
		hub = new NotificationHub((pool as Pool & { options: { connectionString: string } }).options.connectionString);
		hubs.set(pool, hub);
	}

	return hub.subscribe(channel, key, listener);
}
