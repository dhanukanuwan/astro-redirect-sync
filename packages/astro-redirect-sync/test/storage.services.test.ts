import type { Storage } from '@wpdoctor/astro-redirect-sync-core';
import { createClient } from 'redis';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { storageContract } from '../../astro-redirect-sync-core/test/storage-contract.js';
import { redis, upstash, type StorageContext } from '../src/index.js';
import { createStorage } from '../src/storage/descriptor.js';
import createRedis from '../src/storage/entrypoints/redis.js';
import createUpstash from '../src/storage/entrypoints/upstash.js';

// The redis() and upstash() descriptors' modules, as a server bundle runs them: made from the
// descriptor and the environment, against a real Redis and serverless-redis-http in front of it.
// Run by `sh scripts/test-services.sh`, or by CI's storage job.

/** Every node-redis client made here, the Redis module's among them, so the suite can close them. */
const made = vi.hoisted(() => [] as { destroy(): void }[]);

vi.mock('redis', async (importOriginal) => {
	const real = await importOriginal<typeof import('redis')>();
	return {
		...real,
		createClient: (...options: Parameters<typeof real.createClient>) => {
			const client = real.createClient(...options);
			made.push(client);
			return client;
		},
	};
});

function required(name: string): string {
	const value = process.env[name];
	if (value === undefined || value === '') {
		throw new Error(`${name} is not set. Run sh scripts/test-services.sh, which starts Redis and sets it.`);
	}
	return value;
}

const REDIS_URL = required('REDIS_URL');
const variables: Record<string, string> = {
	REDIS_URL,
	UPSTASH_REDIS_REST_URL: required('UPSTASH_URL'),
	UPSTASH_REDIS_REST_TOKEN: required('UPSTASH_TOKEN'),
};
const environment: StorageContext = { env: (name) => variables[name] };

const admin = createClient({ url: REDIS_URL });

beforeAll(async () => {
	await admin.connect();
	const size = await admin.dbSize();
	if (size !== 0) {
		await admin.close();
		throw new Error(
			`The database at REDIS_URL holds ${String(size)} keys. The contract suite empties it between tests, so point REDIS_URL at an empty database of its own.`,
		);
	}
});

afterAll(async () => {
	await admin.close();
	// The modules' clients, some still trying to reach a Redis that isn't there.
	for (const client of made.filter((client) => client !== admin)) {
		client.destroy();
	}
});

async function empty(): Promise<void> {
	await admin.flushDb();
}

function twinOf(storage: Storage, other: Storage): Storage {
	return { ...other, name: `${storage.name} (twin)` };
}

const redisModule = (keyPrefix = '') => createStorage(redis({ keyPrefix }), createRedis, environment);
const upstashModule = (keyPrefix = '') => createStorage(upstash({ keyPrefix }), createUpstash, environment);

storageContract(
	"redis()'s module, with upstash()'s as the twin",
	async () => {
		const storage = await redisModule();
		return { storage, twin: twinOf(storage, await upstashModule()), cleanup: empty };
	},
	{ shared: true },
);

storageContract(
	"upstash()'s module with a keyPrefix, beside another site's keys",
	async () => {
		await admin.set('site-b:version', 'another site');
		await admin.set('site-a', 'not under the prefix');
		const storage = await upstashModule('site-a:');
		return { storage, twin: twinOf(storage, await redisModule('site-a:')), cleanup: empty };
	},
	{ shared: true },
);

describe('the Redis module', () => {
	test('stores keys under the keyPrefix, where other clients see them', async () => {
		await (await redisModule('site-a:')).set('version', 'abc');
		expect(await admin.get('site-a:version')).toBe('abc');
		await empty();
	});

	test('gives a store that fails at once while Redis is away', async () => {
		variables.AWAY_URL = 'redis://127.0.0.1:1';
		const storage = await createStorage(redis({ urlEnv: 'AWAY_URL' }), createRedis, environment);
		const started = Date.now();
		await expect(storage.get('version')).rejects.toThrow();
		expect(Date.now() - started).toBeLessThan(1000);
	});
});
