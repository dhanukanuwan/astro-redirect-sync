import { Redis as UpstashRedis } from '@upstash/redis';
import { Redis as IORedis } from 'ioredis';
import { createClient } from 'redis';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { redis, type Storage } from '../src/index.js';
import { storageContract } from './storage-contract.js';

// redis() with the real clients against a real Redis, and Upstash's REST client against
// serverless-redis-http in front of the same Redis. Run by `sh scripts/test-services.sh`, which
// starts both in Docker, or by CI with service containers.

function required(name: string): string {
	const value = process.env[name];
	if (value === undefined || value === '') {
		throw new Error(`${name} is not set. Run sh scripts/test-services.sh, which starts Redis and sets it.`);
	}
	return value;
}

const REDIS_URL = required('REDIS_URL');
const UPSTASH_URL = required('UPSTASH_URL');
const UPSTASH_TOKEN = required('UPSTASH_TOKEN');

function nodeRedisClient(keyPrefix?: string) {
	return createClient({ url: REDIS_URL, ...(keyPrefix === undefined ? {} : { keyPrefix }) });
}

type NodeRedis = ReturnType<typeof nodeRedisClient>;

/** A plain connection for the setup: it empties the database between tests. */
let admin: NodeRedis;
const opened: { close(): Promise<unknown> }[] = [];

async function nodeRedis(keyPrefix?: string): Promise<NodeRedis> {
	const client = nodeRedisClient(keyPrefix);
	await client.connect();
	opened.push({ close: () => client.close() });
	return client;
}

function ioredis(keyPrefix?: string): IORedis {
	const client = keyPrefix === undefined ? new IORedis(REDIS_URL) : new IORedis(REDIS_URL, { keyPrefix });
	opened.push({ close: () => client.quit() });
	return client;
}

function upstash(): UpstashRedis {
	return new UpstashRedis({
		url: UPSTASH_URL,
		token: UPSTASH_TOKEN,
		automaticDeserialization: false,
		enableTelemetry: false,
	});
}

beforeAll(async () => {
	admin = nodeRedisClient();
	await admin.connect();
	// The suite empties the database after every test, so it must start with one of its own.
	const size = await admin.dbSize();
	if (size !== 0) {
		await admin.close();
		throw new Error(
			`The database at REDIS_URL holds ${String(size)} keys. The contract suite empties it between tests, so point REDIS_URL at an empty database of its own.`,
		);
	}
});

afterAll(async () => {
	await Promise.all(opened.map((client) => client.close()));
	await admin.close();
});

async function empty(): Promise<void> {
	await admin.flushDb();
}

function twinOf(storage: Storage, other: Storage): Storage {
	return { ...other, name: `${storage.name} (twin)` };
}

storageContract(
	'redis() with node-redis',
	async () => {
		const storage = redis(await nodeRedis());
		return { storage, twin: twinOf(storage, redis(await nodeRedis())), cleanup: empty };
	},
	{ shared: true },
);

storageContract(
	'redis() with ioredis, and node-redis as the twin',
	async () => {
		const storage = redis(ioredis());
		return { storage, twin: twinOf(storage, redis(await nodeRedis())), cleanup: empty };
	},
	{ shared: true },
);

// Another site's keys sit in the same database: the keyPrefix must keep them out of every list.
async function anotherSite(): Promise<void> {
	await admin.set('site-b:version', 'another site');
	await admin.set('site-a', 'not under the prefix');
}

storageContract(
	'redis() with node-redis and a keyPrefix',
	async () => {
		await anotherSite();
		const storage = redis(await nodeRedis('site-a:'));
		return { storage, twin: twinOf(storage, redis(ioredis('site-a:'))), cleanup: empty };
	},
	{ shared: true },
);

storageContract(
	'redis() with ioredis and a keyPrefix',
	async () => {
		await anotherSite();
		const storage = redis(ioredis('site-a:'));
		return { storage, twin: twinOf(storage, redis(await nodeRedis('site-a:'))), cleanup: empty };
	},
	{ shared: true },
);

storageContract(
	"redis() with Upstash's REST client, and ioredis as the twin",
	() => {
		const storage = redis(upstash());
		return { storage, twin: twinOf(storage, redis(ioredis())), cleanup: empty };
	},
	{ shared: true },
);

describe('redis() with the real clients', () => {
	test('a keyPrefix stores keys under it, where other clients see them', async () => {
		await redis(await nodeRedis('site-a:')).set('version', 'abc');
		expect(await admin.get('site-a:version')).toBe('abc');
		await empty();
	});

	test("refuses Upstash's client as it comes, which parses JSON in values", () => {
		expect(() => redis(new UpstashRedis({ url: UPSTASH_URL, token: UPSTASH_TOKEN, enableTelemetry: false }))).toThrow(
			'automaticDeserialization: false',
		);
	});
});
