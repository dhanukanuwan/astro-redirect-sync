import type { KVNamespace } from '@cloudflare/workers-types/index.js';
import { Miniflare } from 'miniflare';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { cloudflareKV, type KVListPage, type KVNamespaceLike, type Storage } from '../src/index.js';
import { storageContract } from './storage-contract.js';

// Workers KV under Miniflare: the workerd runtime with a local KV store, reached from Node. Two
// bindings name one namespace, as two Workers would, so the twin is a second handle on the data.
let miniflare: Miniflare;
let namespace: KVNamespaceLike;
let twin: KVNamespaceLike;

beforeAll(async () => {
	miniflare = new Miniflare({
		enableDevRegistry: false,
		telemetry: { enabled: false },
		workers: [
			{
				config: {
					name: 'storage-contract',
					compatibilityDate: '2026-12-01',
					manifest: {
						mainModule: 'index.mjs',
						modules: { 'index.mjs': { type: 'esm', contents: 'export default { fetch: () => new Response() };' } },
					},
					env: {
						REDIRECTS: { type: 'kv', id: 'storage-contract' },
						REDIRECTS_TWIN: { type: 'kv', id: 'storage-contract' },
					},
				},
			},
		],
	});
	namespace = await miniflare.getKVNamespace('REDIRECTS');
	twin = await miniflare.getKVNamespace('REDIRECTS_TWIN');
}, 30_000);

afterAll(async () => {
	await miniflare.dispose();
});

/** Empties the namespace between tests: KV has no "delete all". */
async function empty(): Promise<void> {
	const storage = cloudflareKV(namespace);
	await Promise.all((await storage.list('')).map((key) => storage.delete(key)));
}

storageContract(
	'cloudflareKV() under Miniflare',
	() => ({
		storage: cloudflareKV(namespace),
		twin: { ...cloudflareKV(twin), name: 'cloudflare-kv (twin)' },
		cleanup: empty,
	}),
	{ shared: true },
);

/** A stand-in namespace that records its calls and gives the pages it is handed. */
function fakeNamespace(pages: KVListPage[] = []): KVNamespaceLike & { calls: string[] } {
	const calls: string[] = [];
	return {
		calls,
		get(key) {
			calls.push(`get ${key}`);
			return Promise.resolve(null);
		},
		put(key) {
			calls.push(`put ${key}`);
			return Promise.resolve();
		},
		delete(key) {
			calls.push(`delete ${key}`);
			return Promise.resolve();
		},
		list(options) {
			calls.push(`list ${JSON.stringify(options)}`);
			const page = pages.shift();
			return page === undefined ? Promise.reject(new Error('no more pages')) : Promise.resolve(page);
		},
	};
}

describe('cloudflareKV()', () => {
	test('is named cloudflare-kv', () => {
		expect(cloudflareKV(fakeNamespace()).name).toBe('cloudflare-kv');
	});

	test('takes a KVNamespace binding as it is', () => {
		// Compiles only while a binding from @cloudflare/workers-types fits KVNamespaceLike.
		const fromBinding: (binding: KVNamespace) => Storage = cloudflareKV;
		expect(fromBinding).toBe(cloudflareKV);
	});

	test.each([
		['undefined', undefined, 'got undefined'],
		['null', null, 'got null'],
		['a string', 'REDIRECTS', 'got string'],
		[
			'an object without the methods',
			{ get: 'not a method' },
			'got an object without the get, put, delete and list of a KV namespace',
		],
	])('refuses %s, as when a binding is missing', (_name, value, said) => {
		expect(() => cloudflareKV(value as unknown as KVNamespaceLike)).toThrow(TypeError);
		expect(() => cloudflareKV(value as unknown as KVNamespaceLike)).toThrow(
			`cloudflareKV() takes a Workers KV namespace, such as env.REDIRECTS, and ${said}. Check that the binding is declared for this Worker.`,
		);
	});

	test('refuses a key before KV sees it', async () => {
		const fake = fakeNamespace();
		const storage = cloudflareKV(fake);
		await expect(storage.get('.')).rejects.toThrow(TypeError);
		await expect(storage.set('rules/1', 'x')).rejects.toThrow(TypeError);
		await expect(storage.delete('')).rejects.toThrow(TypeError);
		await expect(storage.list('a b')).rejects.toThrow(TypeError);
		expect(fake.calls).toEqual([]);
	});

	test('lists every page, passing on the cursor, and no prefix for an empty one', async () => {
		const fake = fakeNamespace([
			{ keys: [{ name: 'a' }], list_complete: false, cursor: 'page-2' },
			{ keys: [{ name: 'b' }], list_complete: true },
		]);
		expect(await cloudflareKV(fake).list('')).toEqual(['a', 'b']);
		expect(fake.calls).toEqual(['list {}', 'list {"cursor":"page-2"}']);
	});

	test.each([
		['no cursor', { keys: [], list_complete: false }],
		['an empty cursor', { keys: [], list_complete: false, cursor: '' }],
	])('stops with an error when a page that is not the last has %s', async (_name, page: KVListPage) => {
		await expect(cloudflareKV(fakeNamespace([page])).list('rules:')).rejects.toThrow(
			'Workers KV gave a page of keys that is not the last, and no cursor to the next.',
		);
	});

	test("passes KV's own errors on", async () => {
		await expect(cloudflareKV(fakeNamespace()).list('rules:')).rejects.toThrow('no more pages');
	});
});
