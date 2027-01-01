import type { Redis as UpstashRedis } from '@upstash/redis';
import type { Redis as IORedis } from 'ioredis';
import type { RedisClientType } from 'redis';
import { describe, expect, test } from 'vitest';
import {
	redis,
	type IORedisClientLike,
	type NodeRedisClientLike,
	type RedisClientLike,
	type RedisOptions,
	type Storage,
	type UpstashClientLike,
} from '../src/index.js';
import { storageContract } from './storage-contract.js';

// Stand-in clients over one database in memory, which behave as the real ones do where it
// matters: the keyPrefix goes on get, set and del but not on SCAN's pattern or replies, SCAN
// gives small pages, and it repeats a key across pages as Redis may. The real clients run the
// same contract in redis.services.test.ts.

const PAGE = 7;

class FakeDatabase {
	readonly values = new Map<string, string>();

	/** SCAN over the keys as they are now: `PAGE` keys a call, repeating the last of the page before. */
	scan(cursor: number, pattern: string): [number, string[]] {
		if (!pattern.endsWith('*') || /[*?[\]\\]/.test(pattern.slice(0, -1))) {
			throw new Error(`The stand-in only matches a prefix and a *, not ${pattern}`);
		}
		const prefix = pattern.slice(0, -1);
		const keys = [...this.values.keys()].filter((key) => key.startsWith(prefix)).sort();
		const start = Math.max(0, cursor - 1);
		const next = cursor + PAGE;
		return [next >= keys.length ? 0 : next, keys.slice(start, next)];
	}
}

function nodeRedisClient(
	database: FakeDatabase,
	{ keyPrefix, version = 5 }: { keyPrefix?: string; version?: 4 | 5 } = {},
): NodeRedisClientLike {
	const prefix = keyPrefix ?? '';
	return {
		options: keyPrefix === undefined ? {} : { keyPrefix },
		get: (key) => Promise.resolve(database.values.get(prefix + key) ?? null),
		set: (key, value) => Promise.resolve(void database.values.set(prefix + key, value)),
		del: (key) => Promise.resolve(database.values.delete(prefix + key) ? 1 : 0),
		async *scanIterator({ MATCH }) {
			let cursor = 0;
			do {
				const [next, keys] = database.scan(cursor, MATCH);
				await Promise.resolve();
				if (version === 4) {
					yield* keys;
				} else {
					yield keys;
				}
				cursor = next;
			} while (cursor !== 0);
		},
	};
}

function ioredisClient(database: FakeDatabase, { keyPrefix }: { keyPrefix?: string } = {}): IORedisClientLike {
	const prefix = keyPrefix ?? '';
	return {
		options: keyPrefix === undefined ? {} : { keyPrefix },
		get: (key) => Promise.resolve(database.values.get(prefix + key) ?? null),
		set: (key, value) => Promise.resolve(void database.values.set(prefix + key, value)),
		del: (key) => Promise.resolve(database.values.delete(prefix + key) ? 1 : 0),
		scan: (cursor, _match, pattern) => {
			const [next, keys] = database.scan(Number(cursor), pattern);
			return Promise.resolve([String(next), keys]);
		},
		scanStream: () => undefined,
	};
}

/** Upstash gives the cursor as a string; this one gives a number, which the adapter must handle too. */
function upstashClient(database: FakeDatabase): UpstashClientLike & { opts?: unknown } {
	return {
		opts: { automaticDeserialization: false },
		get: (key) => Promise.resolve(database.values.get(key) ?? null),
		set: (key, value) => Promise.resolve(void database.values.set(key, value)),
		del: (key) => Promise.resolve(database.values.delete(key) ? 1 : 0),
		scan: (cursor, { match }) => Promise.resolve(database.scan(Number(cursor), match)),
	};
}

function shared(
	make: (database: FakeDatabase) => RedisClientLike,
	otherKeys: string[] = [],
	options: RedisOptions = {},
) {
	return () => {
		const database = new FakeDatabase();
		// Another site's keys in the same database, which a keyPrefix keeps out of sight.
		for (const key of otherKeys) {
			database.values.set(key, 'another site');
		}
		const storage = redis(make(database), options);
		return { storage, twin: { ...redis(make(database), options), name: `${storage.name} (twin)` } };
	};
}

storageContract('redis() with a node-redis client (stand-in)', shared(nodeRedisClient), { shared: true });
storageContract(
	'redis() with a node-redis 4 client and a keyPrefix (stand-in)',
	shared((database) => nodeRedisClient(database, { keyPrefix: 'site-a:', version: 4 }), ['site-b:version']),
	{ shared: true },
);
storageContract('redis() with an ioredis client (stand-in)', shared(ioredisClient), { shared: true });
storageContract(
	'redis() with an ioredis client and a keyPrefix (stand-in)',
	shared((database) => ioredisClient(database, { keyPrefix: 'site-a:' }), ['site-b:version', 'site-a']),
	{ shared: true },
);
storageContract('redis() with an Upstash client (stand-in)', shared(upstashClient), { shared: true });
storageContract(
	'redis() with an Upstash client and its own keyPrefix (stand-in)',
	shared(upstashClient, ['site-b:version', 'site-a'], { keyPrefix: 'site-a:' }),
	{ shared: true },
);
storageContract(
	"redis() with its own keyPrefix after an ioredis client's (stand-in)",
	shared((database) => ioredisClient(database, { keyPrefix: 'app:' }), ['app:site-b:version', 'site-a:version'], {
		keyPrefix: 'site-a:',
	}),
	{ shared: true },
);

/** A method that does nothing, for objects that only need to have one. */
function nothing(): undefined {
	return undefined;
}

describe('redis()', () => {
	test('takes the real clients as they are', () => {
		// Compiles only while each library's client fits RedisClientLike.
		const fromNodeRedis: (client: RedisClientType) => Storage = redis;
		const fromIORedis: (client: IORedis) => Storage = redis;
		const fromUpstash: (client: UpstashRedis) => Storage = redis;
		expect([fromNodeRedis, fromIORedis, fromUpstash]).toEqual([redis, redis, redis]);
	});

	test('is named for the client: redis, or upstash', () => {
		const database = new FakeDatabase();
		expect(redis(nodeRedisClient(database)).name).toBe('redis');
		expect(redis(ioredisClient(database)).name).toBe('redis');
		expect(redis(upstashClient(database)).name).toBe('upstash');
	});

	test.each([
		['undefined', undefined],
		['null', null],
		['a URL', 'redis://localhost:6379'],
		['an object without get, set and del', { scan: nothing }],
		['a client without scan', { get: nothing, set: nothing, del: nothing }],
	])('refuses %s', (_name, value) => {
		expect(() => redis(value as unknown as RedisClientLike)).toThrow(
			'redis() takes a client from redis (node-redis), ioredis or @upstash/redis. Check that the client is made before the store.',
		);
	});

	test.each([
		['without opts', {}],
		['with automaticDeserialization on', { opts: { automaticDeserialization: true } }],
		['with automaticDeserialization left out', { opts: {} }],
	])('refuses an Upstash client %s', (_name, extra) => {
		const client = { ...upstashClient(new FakeDatabase()), opts: undefined, ...extra };
		expect(() => redis(client)).toThrow(TypeError);
		expect(() => redis(client)).toThrow(
			"redis() takes an Upstash client made with automaticDeserialization: false. Without it, Upstash reads JSON in a value back as an object or a number, so values wouldn't come back as they were stored.",
		);
	});

	test('refuses a keyPrefix that is not a string, such as a Buffer', () => {
		const client = { ...nodeRedisClient(new FakeDatabase()), options: { keyPrefix: new Uint8Array([97, 58]) } };
		expect(() => redis(client)).toThrow(
			"redis() takes a client whose keyPrefix is a string, so it can list the client's keys.",
		);
	});

	test("puts its own keyPrefix after the client's, and checks keys without them", async () => {
		const database = new FakeDatabase();
		const storage = redis(nodeRedisClient(database, { keyPrefix: 'app:' }), { keyPrefix: 'site-a:' });
		const key = `rules:${'a'.repeat(194)}`;
		await storage.set(key, 'long');
		expect([...database.values.keys()]).toEqual([`app:site-a:${key}`]);
		expect(await storage.list('rules:')).toEqual([key]);
		await expect(storage.get('.')).rejects.toThrow(TypeError);
	});

	test.each([
		['a slash', 'site/a'],
		['a dot alone', '.'],
		['over 200 characters', 'a'.repeat(201)],
		['a number', 7],
	])('refuses a keyPrefix with %s', (_name, keyPrefix) => {
		expect(() => redis(ioredisClient(new FakeDatabase()), { keyPrefix: keyPrefix as string })).toThrow(
			new TypeError(
				`redis() takes a keyPrefix of up to 200 characters of A–Z, a–z, 0–9, ":", ".", "_" and "-": ${JSON.stringify(keyPrefix)}`,
			),
		);
	});

	test.each([
		['undefined', { options: undefined }],
		['null', { options: { keyPrefix: null } }],
		['empty', { options: { keyPrefix: '' } }],
	])('takes a keyPrefix that is %s as none', async (_name, extra) => {
		const database = new FakeDatabase();
		database.values.set('version', 'abc');
		expect(await redis({ ...ioredisClient(database), ...extra }).list('')).toEqual(['version']);
	});

	test('refuses a value that is not text, as from a client that decodes replies', async () => {
		const client = { ...upstashClient(new FakeDatabase()), get: () => Promise.resolve(42) };
		await expect(redis(client).get('version')).rejects.toThrow(
			'Redis gave a number for version, not text. Check how the client decodes replies.',
		);
	});

	test('refuses a key before the client sees it', async () => {
		const calls: string[] = [];
		const record = (name: string) => () => {
			calls.push(name);
			return Promise.resolve(null);
		};
		const client: IORedisClientLike = {
			get: record('get'),
			set: record('set'),
			del: record('del'),
			scan: () => Promise.reject(new Error('scan')),
			scanStream: () => undefined,
		};
		const storage = redis(client);
		await expect(storage.get('..')).rejects.toThrow(TypeError);
		await expect(storage.set('rules/1', 'x')).rejects.toThrow(TypeError);
		await expect(storage.delete('')).rejects.toThrow(TypeError);
		await expect(storage.list('a*')).rejects.toThrow(TypeError);
		expect(calls).toEqual([]);
	});

	test("passes the client's own errors on", async () => {
		const client = {
			...ioredisClient(new FakeDatabase()),
			set: () => Promise.reject(new Error('READONLY You cannot write against a read only replica.')),
		};
		await expect(redis(client).set('version', 'abc')).rejects.toThrow('READONLY');
	});
});
