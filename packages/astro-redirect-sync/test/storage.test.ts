import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BlobsServer } from '@netlify/blobs/server';
import { memory as memoryStore, type KVNamespaceLike } from '@wpdoctor/astro-redirect-sync-core';
import { sessionDrivers } from 'astro/config';
import type { Driver } from 'unstorage';
import memoryDriverModule from 'unstorage/drivers/memory';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import {
	DEFAULT_BLOBS_STORE,
	MAX_KEY_PREFIX_LENGTH,
	cloudflareKV,
	memory,
	netlifyBlobs,
	redis,
	unstorage,
	upstash,
	type StorageContext,
	type StorageDescriptor,
	type StorageFactory,
} from '../src/index.js';
import { createStorage } from '../src/storage/descriptor.js';
import createCloudflareKV from '../src/storage/entrypoints/cloudflare-kv.js';
import createMemory from '../src/storage/entrypoints/memory.js';
import createNetlifyBlobs from '../src/storage/entrypoints/netlify-blobs.js';
import createRedis, { CONNECT_WAIT } from '../src/storage/entrypoints/redis.js';
import createUpstash from '../src/storage/entrypoints/upstash.js';
import { env as workerEnv } from './stubs/cloudflare-workers.js';

// unstorage's driver modules arrive untyped (see unstorage.test.ts in the core).
const memoryDriver = memoryDriverModule as unknown as () => Driver;

/** Stands in for the clients the Redis and Upstash entrypoints make: one shared store of values. */
const clients = vi.hoisted(() => {
	const values = new Map<string, string>();
	const made: { library: string; options: unknown; listeners: string[] }[] = [];
	const connect = { result: (): Promise<unknown> => Promise.resolve() };
	const commands = {
		get: (key: string) => Promise.resolve(values.get(key) ?? null),
		set: (key: string, value: string) => {
			values.set(key, value);
			return Promise.resolve('OK');
		},
		del: (key: string) => Promise.resolve(Number(values.delete(key))),
	};
	function keysLike(pattern: string): string[] {
		return [...values.keys()].filter((key) => key.startsWith(pattern.slice(0, -1)));
	}
	return {
		values,
		made,
		connect,
		createClient(options: unknown) {
			const record = { library: 'redis', options, listeners: [] as string[] };
			made.push(record);
			return {
				...commands,
				on(event: string) {
					record.listeners.push(event);
				},
				connect: () => connect.result(),
				async *scanIterator({ MATCH }: { MATCH: string }) {
					yield await Promise.resolve(keysLike(MATCH));
				},
			};
		},
		upstash(options: unknown) {
			made.push({ library: '@upstash/redis', options, listeners: [] });
			return {
				...commands,
				opts: options,
				scan: (_cursor: string, { match }: { match: string }) => Promise.resolve(['0', keysLike(match)]),
			};
		},
	};
});

vi.mock('redis', () => ({ createClient: (options: unknown) => clients.createClient(options) }));
vi.mock('@upstash/redis', () => ({
	Redis: function Redis(options: unknown) {
		return clients.upstash(options);
	},
}));

/** A runtime environment with these variables set. */
function context(variables: Record<string, string> = {}): StorageContext {
	return { env: (name) => variables[name] };
}

beforeEach(() => {
	clients.values.clear();
	clients.made.length = 0;
	clients.connect.result = () => Promise.resolve();
});

describe('the storage option', () => {
	test('memory()', () => {
		expect(memory()).toEqual({ entrypoint: '@wpdoctor/astro-redirect-sync/storage/memory', config: {} });
	});

	test('cloudflareKV({ binding })', () => {
		expect(cloudflareKV({ binding: 'REDIRECTS' })).toEqual({
			entrypoint: '@wpdoctor/astro-redirect-sync/storage/cloudflare-kv',
			config: { binding: 'REDIRECTS' },
		});
	});

	test.each([
		['no options', undefined],
		['no binding', {}],
		['a binding with a dash', { binding: 'MY-KV' }],
		['the namespace itself', { binding: { get: () => null } }],
	])('cloudflareKV() refuses %s', (_name, options) => {
		expect(() => cloudflareKV(options as never)).toThrow(TypeError);
		expect(() => cloudflareKV(options as never)).toThrow(
			"cloudflareKV() takes the name of a KV binding, such as cloudflareKV({ binding: 'REDIRECTS' })",
		);
	});

	test('netlifyBlobs()', () => {
		expect(netlifyBlobs()).toEqual({
			entrypoint: '@wpdoctor/astro-redirect-sync/storage/netlify-blobs',
			config: { name: DEFAULT_BLOBS_STORE },
		});
		expect(netlifyBlobs({ name: 'redirects' }).config).toEqual({ name: 'redirects' });
		expect(netlifyBlobs({ name: 'å'.repeat(32) }).config).toEqual({ name: 'å'.repeat(32) });
	});

	test.each([
		['an empty name', { name: '' }],
		['a name with a slash', { name: 'site/redirects' }],
		['a name over 64 bytes', { name: 'å'.repeat(33) }],
		['options that are not an object', 'redirects'],
	])('netlifyBlobs() refuses %s', (_name, options) => {
		expect(() => netlifyBlobs(options as never)).toThrow(
			new TypeError(
				`netlifyBlobs() takes a store name of 1–64 bytes without "/": ${JSON.stringify(typeof options === 'string' ? undefined : options.name)}`,
			),
		);
	});

	test('redis()', () => {
		expect(redis()).toEqual({
			entrypoint: '@wpdoctor/astro-redirect-sync/storage/redis',
			config: { urlEnv: 'REDIS_URL', keyPrefix: '' },
		});
		expect(redis({ urlEnv: 'CACHE_URL', keyPrefix: 'site-a:' }).config).toEqual({
			urlEnv: 'CACHE_URL',
			keyPrefix: 'site-a:',
		});
	});

	test('upstash()', () => {
		expect(upstash()).toEqual({
			entrypoint: '@wpdoctor/astro-redirect-sync/storage/upstash',
			config: { keyPrefix: '' },
		});
		expect(upstash({ urlEnv: 'KV_URL', tokenEnv: 'KV_TOKEN', keyPrefix: 'a.' }).config).toEqual({
			urlEnv: 'KV_URL',
			tokenEnv: 'KV_TOKEN',
			keyPrefix: 'a.',
		});
	});

	test.each([
		['redis', () => redis({ urlEnv: 'redis://user:secret@cache.example.com:6379' }), 'redis() urlEnv'],
		['upstash', () => upstash({ urlEnv: 'https://eu1.upstash.example.com' }), 'upstash() urlEnv'],
		[
			'upstash',
			() => upstash({ tokenEnv: 'AXmTASQgYjE2ZmQ4NzctZDA0Mi00MzQ2LWI5ZTAtNTM1YjQ0NWJiMTE2=' }),
			'upstash() tokenEnv',
		],
		['redis', () => redis({ urlEnv: 'A'.repeat(65) }), 'redis() urlEnv'],
	])('%s() refuses a credential where the name of its variable goes', (_name, make, what) => {
		expect(make).toThrow(
			new TypeError(
				`${what} is the name of the environment variable that holds it, not the value: credentials never go in astro.config.mjs, because its settings are written into the server bundle.`,
			),
		);
	});

	test.each([
		[() => redis({ urlEnv: 'REDIS URL' }), 'redis() urlEnv', '"REDIS URL"'],
		[() => upstash({ tokenEnv: '1TOKEN' }), 'upstash() tokenEnv', '"1TOKEN"'],
		[() => redis({ urlEnv: 6379 as never }), 'redis() urlEnv', '6379'],
	])('refuses a name that no variable has', (make, what, value) => {
		expect(make).toThrow(new TypeError(`${what} is the name of an environment variable, such as REDIS_URL: ${value}`));
	});

	test.each([
		['a slash', 'site/a'],
		['a space', 'site a'],
		[`over ${String(MAX_KEY_PREFIX_LENGTH)} characters`, 'a'.repeat(MAX_KEY_PREFIX_LENGTH + 1)],
	])('redis() and upstash() refuse a keyPrefix with %s', (_name, keyPrefix) => {
		expect(() => redis({ keyPrefix })).toThrow(
			`redis() keyPrefix is up to ${String(MAX_KEY_PREFIX_LENGTH)} characters`,
		);
		expect(() => upstash({ keyPrefix })).toThrow('upstash() keyPrefix is up to');
	});

	test("unstorage() takes Astro's session drivers", () => {
		expect(unstorage(sessionDrivers.fsLite({ base: '.redirects' }))).toEqual({
			entrypoint: 'unstorage/drivers/fs-lite',
			config: { base: '.redirects' },
			type: 'unstorage',
		});
		expect(unstorage(sessionDrivers.redis())).toEqual({
			entrypoint: 'unstorage/drivers/redis',
			config: {},
			type: 'unstorage',
		});
		const url = new URL('file:///site/src/driver.mjs');
		expect(unstorage({ entrypoint: url }).entrypoint).toBe(url);
	});

	test.each([
		['nothing', undefined],
		['an empty entrypoint', { entrypoint: '' }],
		['a driver object', memoryDriver()],
	])('unstorage() refuses %s', (_name, driver) => {
		expect(() => unstorage(driver as never)).toThrow(
			new TypeError(
				"unstorage() takes an unstorage driver as Astro's session drivers give one, such as unstorage(sessionDrivers.fsLite({ base: '.redirects' })).",
			),
		);
	});

	test('unstorage() refuses a config that is not an object', () => {
		expect(() => unstorage({ entrypoint: 'unstorage/drivers/memory', config: ['a'] as never })).toThrow(
			new TypeError('unstorage() takes a driver whose config is an object: ["a"]'),
		);
	});

	test("unstorage() refuses the cloudflareKVBinding driver, which can't find the binding", () => {
		expect(() => unstorage(sessionDrivers.cloudflareKVBinding({ binding: 'SESSION' }))).toThrow(
			'Use cloudflareKV({ binding }) from @wpdoctor/astro-redirect-sync.',
		);
	});

	test.each([
		['memory()', memory()],
		['cloudflareKV()', cloudflareKV({ binding: 'REDIRECTS' })],
		['netlifyBlobs()', netlifyBlobs()],
		['redis()', redis({ keyPrefix: 'site-a:' })],
		['upstash()', upstash({ urlEnv: 'KV_URL' })],
		['unstorage()', unstorage(sessionDrivers.lruCache({ max: 10 }))],
	])('%s survives being written into the bundle as JSON', (_name, descriptor) => {
		expect(JSON.parse(JSON.stringify(descriptor))).toEqual(descriptor);
	});
});

describe('createStorage()', () => {
	const descriptor: StorageDescriptor = { entrypoint: './src/redirect-storage.ts', config: { site: 'a' } };

	test("makes the store with the module's factory, its config and the context", async () => {
		const seen: unknown[] = [];
		const store = memoryStore();
		const variables = context({ SITE: 'a' });
		const made = await createStorage(
			descriptor,
			(config: unknown, given: StorageContext) => {
				seen.push(config, given.env('SITE'));
				return Promise.resolve(store);
			},
			variables,
		);
		expect(made).toBe(store);
		expect(seen).toEqual([{ site: 'a' }, 'a']);
	});

	test('gives a factory an empty config when the descriptor has none', async () => {
		let seen: unknown;
		await createStorage(
			{ entrypoint: './store.ts' },
			(config: unknown) => {
				seen = config;
				return memoryStore();
			},
			context(),
		);
		expect(seen).toEqual({});
	});

	test('wraps an unstorage driver factory', async () => {
		const storage = await createStorage(
			{ entrypoint: 'unstorage/drivers/memory', type: 'unstorage' },
			memoryDriver,
			context(),
		);
		expect(storage.name).toBe('unstorage (memory)');
		await storage.set('a:b', 'c');
		expect(await storage.list('a:')).toEqual(['a:b']);
	});

	test.each([
		['no default export', undefined],
		['a default export that is not a function', { default: () => null }],
	])('refuses a module with %s', async (_name, factory) => {
		await expect(createStorage(descriptor, factory, context())).rejects.toThrow(
			new TypeError('The storage module ./src/redirect-storage.ts has no default export that makes a store.'),
		);
	});

	test.each([
		['undefined', undefined, 'undefined'],
		['a string', 'memory', 'string'],
		[
			'an object that is not a store',
			{ get: () => null },
			'an object without the name, get, set, delete and list of a store',
		],
	])('refuses a factory that gives %s', async (_name, made, said) => {
		await expect(
			createStorage({ entrypoint: new URL('file:///site/store.mjs') }, () => made, context()),
		).rejects.toThrow(new TypeError(`The storage module file:///site/store.mjs gave ${said}, not a store.`));
	});

	test("passes a factory's own error on", async () => {
		await expect(
			createStorage(
				descriptor,
				() => {
					throw new Error('REDIS_URL is not set');
				},
				context(),
			),
		).rejects.toThrow('REDIS_URL is not set');
	});
});

describe('the memory entrypoint', () => {
	test('makes a new store in memory each time', async () => {
		const first = await createMemory({}, context());
		const second = await createMemory({}, context());
		await first.set('version', 'abc');
		expect(first.name).toBe('memory');
		expect(await second.get('version')).toBeNull();
	});
});

describe('the Workers KV entrypoint', () => {
	afterEach(() => {
		for (const name of Object.keys(workerEnv)) {
			// eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- the stub's bindings, set per test
			delete workerEnv[name];
		}
	});

	test('finds the binding by name in cloudflare:workers', async () => {
		const values = new Map<string, string>();
		const namespace: KVNamespaceLike = {
			get: (key) => Promise.resolve(values.get(key) ?? null),
			put: (key, value) => {
				values.set(key, value);
				return Promise.resolve();
			},
			delete: (key) => Promise.resolve(void values.delete(key)),
			list: () => Promise.resolve({ keys: [...values.keys()].map((name) => ({ name })), list_complete: true }),
		};
		workerEnv.REDIRECTS = namespace;
		const storage = await createCloudflareKV({ binding: 'REDIRECTS' }, context());
		await storage.set('version', 'abc');
		expect(storage.name).toBe('cloudflare-kv');
		expect(values.get('version')).toBe('abc');
	});

	test('says how to declare a binding that is missing', () => {
		expect(() => createCloudflareKV({ binding: 'REDIRECTS' }, context())).toThrow(
			new TypeError(
				'This Worker has no binding named REDIRECTS. Declare the KV namespace in cloudflare.config.ts with bindings.kv(), or name another binding in cloudflareKV({ binding }).',
			),
		);
	});

	test('refuses a binding that is not a KV namespace', () => {
		workerEnv.REDIRECTS = 'a secret';
		expect(() => createCloudflareKV({ binding: 'REDIRECTS' }, context())).toThrow(
			'cloudflareKV() takes a Workers KV namespace, such as env.REDIRECTS, and got string.',
		);
	});
});

describe('the Netlify Blobs entrypoint', () => {
	const token = 'entrypoint-token';
	let folder: string;
	let server: BlobsServer;

	beforeAll(async () => {
		folder = await mkdtemp(join(tmpdir(), 'wpdoctor-blobs-entrypoint-'));
		server = new BlobsServer({ directory: folder, token, logger: () => undefined });
		const address = `http://127.0.0.1:${String((await server.start()).port)}`;
		// What Netlify gives a function: its site, a token and the edge URLs, in base64 JSON.
		globalThis.netlifyBlobsContext = Buffer.from(
			JSON.stringify({ siteID: 'site', token, edgeURL: address, uncachedEdgeURL: address }),
		).toString('base64');
	});

	afterAll(async () => {
		globalThis.netlifyBlobsContext = undefined;
		await server.stop();
		await rm(folder, { recursive: true, force: true });
	});

	test("makes the named store from Netlify's context, and nothing in the config", async () => {
		const storage = await createNetlifyBlobs({ name: 'redirects' }, context());
		const other = await createNetlifyBlobs({ name: 'other' }, context());
		await storage.set('version', 'abc');
		expect(storage.name).toBe('netlify-blobs');
		expect(await (await createNetlifyBlobs({ name: 'redirects' }, context())).get('version')).toBe('abc');
		expect(await other.list('')).toEqual([]);
	});
});

describe('the Redis entrypoint', () => {
	test('reads the URL from the variable named, and fails fast while Redis is away', async () => {
		const storage = await createRedis(
			{ urlEnv: 'CACHE_URL', keyPrefix: '' },
			context({ CACHE_URL: 'redis://cache.example.com:6379' }),
		);
		expect(clients.made).toEqual([
			{
				library: 'redis',
				options: { url: 'redis://cache.example.com:6379', disableOfflineQueue: true },
				listeners: ['error'],
			},
		]);
		expect(storage.name).toBe('redis');
		await storage.set('version', 'abc');
		expect(await storage.list('')).toEqual(['version']);
	});

	test('puts the keyPrefix before every key', async () => {
		const storage = await createRedis(
			{ urlEnv: 'REDIS_URL', keyPrefix: 'site-a:' },
			context({ REDIS_URL: 'redis://r' }),
		);
		await storage.set('version', 'abc');
		expect([...clients.values.keys()]).toEqual(['site-a:version']);
		expect(await storage.list('')).toEqual(['version']);
	});

	test.each([
		['is not set', {}],
		['is empty', { REDIS_URL: '' }],
	])('says what to set when the variable %s', async (_name, variables) => {
		await expect(createRedis({ urlEnv: 'REDIS_URL', keyPrefix: '' }, context(variables))).rejects.toThrow(
			"The environment variable REDIS_URL isn't set, so redis() can't reach Redis. Set it to the database's URL, or name another variable with redis({ urlEnv }).",
		);
		expect(clients.made).toEqual([]);
	});

	test('gives the store when the first connection fails', async () => {
		clients.connect.result = () => Promise.reject(new Error('ECONNREFUSED'));
		const storage = await createRedis({ urlEnv: 'REDIS_URL', keyPrefix: '' }, context({ REDIS_URL: 'redis://r' }));
		expect(storage.name).toBe('redis');
	});

	test(`waits at most ${String(CONNECT_WAIT)} ms for the first connection`, async () => {
		vi.useFakeTimers();
		try {
			clients.connect.result = () => new Promise(() => undefined);
			const made = Promise.resolve(
				createRedis({ urlEnv: 'REDIS_URL', keyPrefix: '' }, context({ REDIS_URL: 'redis://r' })),
			);
			let given = false;
			void made.then(() => {
				given = true;
			});
			await vi.advanceTimersByTimeAsync(CONNECT_WAIT - 1);
			expect(given).toBe(false);
			await vi.advanceTimersByTimeAsync(1);
			expect(given).toBe(true);
			expect((await made).name).toBe('redis');
		} finally {
			vi.useRealTimers();
		}
	});
});

describe('the Upstash entrypoint', () => {
	test("reads Upstash's own variables, with values as stored and no telemetry", async () => {
		const storage = await createUpstash(
			{ keyPrefix: '' },
			context({
				UPSTASH_REDIS_REST_URL: 'https://u.example.com',
				UPSTASH_REDIS_REST_TOKEN: 'secret',
				KV_REST_API_URL: 'x',
			}),
		);
		expect(clients.made).toEqual([
			{
				library: '@upstash/redis',
				options: {
					url: 'https://u.example.com',
					token: 'secret',
					automaticDeserialization: false,
					enableTelemetry: false,
				},
				listeners: [],
			},
		]);
		expect(storage.name).toBe('upstash');
	});

	test("falls back to the variables Vercel's Upstash integration sets", async () => {
		await createUpstash(
			{ keyPrefix: '' },
			context({
				UPSTASH_REDIS_REST_URL: '',
				KV_REST_API_URL: 'https://kv.example.com',
				KV_REST_API_TOKEN: 'kv-secret',
			}),
		);
		expect(clients.made[0]?.options).toMatchObject({ url: 'https://kv.example.com', token: 'kv-secret' });
	});

	test('reads the variables named, and puts the keyPrefix before every key', async () => {
		const storage = await createUpstash(
			{ urlEnv: 'CACHE_URL', tokenEnv: 'CACHE_TOKEN', keyPrefix: 'site-a:' },
			context({ CACHE_URL: 'https://c.example.com', CACHE_TOKEN: 'c', UPSTASH_REDIS_REST_URL: 'unused' }),
		);
		expect(clients.made[0]?.options).toMatchObject({ url: 'https://c.example.com', token: 'c' });
		await storage.set('version', 'abc');
		expect([...clients.values.keys()]).toEqual(['site-a:version']);
	});

	test.each([
		[
			'neither',
			{},
			"upstash() can't reach Upstash: UPSTASH_REDIS_REST_URL or KV_REST_API_URL and UPSTASH_REDIS_REST_TOKEN or KV_REST_API_TOKEN aren't set.",
		],
		[
			'the token',
			{ KV_REST_API_URL: 'https://kv.example.com' },
			"upstash() can't reach Upstash: UPSTASH_REDIS_REST_TOKEN or KV_REST_API_TOKEN isn't set.",
		],
	])('says what to set when %s is missing', (_name, variables, said) => {
		expect(() => createUpstash({ keyPrefix: '' }, context(variables))).toThrow(said);
		expect(clients.made).toEqual([]);
	});

	test('names the variable it was told to read', () => {
		expect(() =>
			createUpstash({ urlEnv: 'CACHE_URL', tokenEnv: 'CACHE_TOKEN', keyPrefix: '' }, context({ CACHE_TOKEN: 't' })),
		).toThrow("upstash() can't reach Upstash: CACHE_URL isn't set.");
	});
});

/** Compiles only while the types fit: a site's own module, typed as a factory. */
export const ownModule: StorageFactory<{ site: string }> = ({ site }, { env }) => {
	const store = memoryStore();
	return env(`${site.toUpperCase()}_OFF`) === undefined ? store : Promise.resolve(store);
};
