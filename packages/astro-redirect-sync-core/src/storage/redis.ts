/**
 * The `redis()` adapter: a Redis database, through node-redis, ioredis or Upstash's REST client.
 */
import { assertStorageKey, assertStoragePrefix, isStorageKey, later, type Storage } from './storage.js';

/** How many keys to ask each `SCAN` for. Redis treats it as a hint. */
const SCAN_COUNT = 1000;

/** A client from `redis` (node-redis), version 4 or later: `createClient()`. */
export interface NodeRedisClientLike {
	get(key: string): Promise<string | null>;
	set(key: string, value: string): Promise<unknown>;
	del(key: string): Promise<unknown>;
	/** Pages of keys (version 5 and later), or one key at a time (version 4). */
	scanIterator(options: { MATCH: string; COUNT: number }): AsyncIterable<string[] | string>;
	readonly options?: { readonly keyPrefix?: unknown } | undefined;
}

/** A client from `ioredis`: `new Redis()`. */
export interface IORedisClientLike {
	get(key: string): Promise<string | null>;
	set(key: string, value: string): Promise<unknown>;
	del(key: string): Promise<unknown>;
	scan(cursor: string, match: 'MATCH', pattern: string, count: 'COUNT', hint: number): Promise<[string, string[]]>;
	scanStream: unknown;
	readonly options?: { readonly keyPrefix?: unknown } | undefined;
}

/**
 * A client from `@upstash/redis`, made with `automaticDeserialization: false`. The adapter reads
 * that option from the client's `opts`, which Upstash's types keep protected, so it isn't here.
 */
export interface UpstashClientLike {
	get(key: string): Promise<unknown>;
	set(key: string, value: string): Promise<unknown>;
	del(key: string): Promise<unknown>;
	scan(cursor: string, options: { match: string; count: number }): Promise<[string | number, string[]]>;
}

/** Whether Upstash will give values as they were stored, rather than parsed as JSON. */
function givesRawValues(client: UpstashClientLike): boolean {
	const { opts } = client as { opts?: { automaticDeserialization?: unknown } | undefined };
	return opts?.automaticDeserialization === false;
}

export type RedisClientLike = NodeRedisClientLike | IORedisClientLike | UpstashClientLike;

export interface RedisOptions {
	/**
	 * Put before every key, so several sites can share one database: `site-a:`. Keys of up to 200
	 * characters still fit, because the adapter checks a key before adding it. Default: none.
	 */
	keyPrefix?: string | undefined;
}

type Kind = 'node-redis' | 'ioredis' | 'upstash';

function hasMethods(value: unknown, methods: string[]): value is Record<string, unknown> {
	if (typeof value !== 'object' || value === null) {
		return false;
	}
	const object = value as Record<string, unknown>;
	return methods.every((method) => typeof object[method] === 'function');
}

/** Which client this is, by the method only it has. */
function kindOf(client: unknown): Kind | undefined {
	if (!hasMethods(client, ['get', 'set', 'del'])) {
		return undefined;
	}
	if (typeof client.scanIterator === 'function') {
		return 'node-redis';
	}
	if (typeof client.scanStream === 'function' && typeof client.scan === 'function') {
		return 'ioredis';
	}
	return typeof client.scan === 'function' ? 'upstash' : undefined;
}

/** The `keyPrefix` the client adds to every key, which `SCAN` patterns and replies don't get. */
function keyPrefixOf(client: NodeRedisClientLike | IORedisClientLike): string {
	const keyPrefix = client.options?.keyPrefix;
	if (keyPrefix === undefined || keyPrefix === null || keyPrefix === '') {
		return '';
	}
	if (typeof keyPrefix !== 'string') {
		throw new TypeError("redis() takes a client whose keyPrefix is a string, so it can list the client's keys.");
	}
	return keyPrefix;
}

/** Lists the keys that match `pattern`, page by page, as each client does it. */
type Scan = (pattern: string) => Promise<string[]>;

function nodeRedisScan(client: NodeRedisClientLike): Scan {
	return async (pattern) => {
		const keys: string[] = [];
		for await (const page of client.scanIterator({ MATCH: pattern, COUNT: SCAN_COUNT })) {
			keys.push(...(Array.isArray(page) ? page : [page]));
		}
		return keys;
	};
}

function ioredisScan(client: IORedisClientLike): Scan {
	return async (pattern) => {
		const keys: string[] = [];
		let cursor = '0';
		do {
			const [next, page] = await client.scan(cursor, 'MATCH', pattern, 'COUNT', SCAN_COUNT);
			keys.push(...page);
			cursor = next;
		} while (cursor !== '0');
		return keys;
	};
}

function upstashScan(client: UpstashClientLike): Scan {
	return async (pattern) => {
		const keys: string[] = [];
		let cursor = '0';
		do {
			const [next, page] = await client.scan(cursor, { match: pattern, count: SCAN_COUNT });
			keys.push(...page);
			cursor = String(next);
		} while (cursor !== '0');
		return keys;
	};
}

/**
 * Keeps the store in Redis, which every instance of a site shares. Pass a connected client:
 *
 * - node-redis: `createClient({ url })`, after `await client.connect()`.
 * - ioredis: `new Redis(url)`.
 * - Upstash: `new Redis({ url, token, automaticDeserialization: false })` from `@upstash/redis`.
 *   Without that option, Upstash reads a stored `'42'` back as the number 42, so the adapter
 *   refuses the client.
 *
 * To share one database between sites, give each a `keyPrefix`, here or on a node-redis or
 * ioredis client: both are kept, the client's first. One Redis server, not a cluster: `SCAN`
 * would see one node's keys.
 *
 * @throws {TypeError} When `client` isn't one of these, or the `keyPrefix` isn't up to 200 key
 *   characters.
 */
export function redis(client: RedisClientLike, options: RedisOptions = {}): Storage {
	const kind = kindOf(client);
	if (kind === undefined) {
		throw new TypeError(
			'redis() takes a client from redis (node-redis), ioredis or @upstash/redis. Check that the client is made before the store.',
		);
	}
	const ownPrefix = options.keyPrefix ?? '';
	if (typeof ownPrefix !== 'string' || (ownPrefix !== '' && !isStorageKey(ownPrefix))) {
		throw new TypeError(
			`redis() takes a keyPrefix of up to 200 characters of A–Z, a–z, 0–9, ":", ".", "_" and "-": ${JSON.stringify(ownPrefix)}`,
		);
	}
	let clientPrefix = '';
	let scan: Scan;
	if (kind === 'node-redis') {
		const nodeRedis = client as NodeRedisClientLike;
		clientPrefix = keyPrefixOf(nodeRedis);
		scan = nodeRedisScan(nodeRedis);
	} else if (kind === 'ioredis') {
		const ioredis = client as IORedisClientLike;
		clientPrefix = keyPrefixOf(ioredis);
		scan = ioredisScan(ioredis);
	} else {
		const upstash = client as UpstashClientLike;
		if (!givesRawValues(upstash)) {
			throw new TypeError(
				"redis() takes an Upstash client made with automaticDeserialization: false. Without it, Upstash reads JSON in a value back as an object or a number, so values wouldn't come back as they were stored.",
			);
		}
		scan = upstashScan(upstash);
	}
	return {
		name: kind === 'upstash' ? 'upstash' : 'redis',
		get(key) {
			return later(async () => {
				assertStorageKey(key);
				const value = await client.get(`${ownPrefix}${key}`);
				if (value !== null && typeof value !== 'string') {
					throw new TypeError(
						`Redis gave a ${typeof value} for ${key}, not text. Check how the client decodes replies.`,
					);
				}
				return value;
			});
		},
		set(key, value) {
			return later(async () => {
				assertStorageKey(key);
				await client.set(`${ownPrefix}${key}`, value);
			});
		},
		delete(key) {
			return later(async () => {
				assertStorageKey(key);
				await client.del(`${ownPrefix}${key}`);
			});
		},
		list(prefix) {
			return later(async () => {
				assertStoragePrefix(prefix);
				// SCAN's pattern and replies don't get the client's prefix. Keys and prefixes hold no glob
				// characters (`*?[]\`), so they are safe in a pattern.
				const before = `${clientPrefix}${ownPrefix}`;
				const keys = await scan(`${before}${prefix}*`);
				// SCAN can give a key twice when the database changes while it runs.
				return [...new Set(keys.map((key) => key.slice(before.length)))];
			});
		},
	};
}
