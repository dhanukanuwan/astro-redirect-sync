import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getStore, type Store } from '@netlify/blobs';
import { BlobsServer } from '@netlify/blobs/server';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { netlifyBlobs, type NetlifyBlobsStoreLike, type Storage } from '../src/index.js';
import { storageContract } from './storage-contract.js';

// Netlify Blobs' local sandbox: the server the Netlify CLI runs for `netlify dev`, keeping blobs in
// a folder. Stores reach it as functions on Netlify reach Blobs, through edge URLs: in the
// sandbox's API mode, a list with a prefix finds nothing (11.1.15 reads the query string as part of
// the store's name).
const SITE_ID = 'storage-contract';
const TOKEN = 'storage-contract-token';

const directory = await mkdtemp(join(tmpdir(), 'wpdoctor-blobs-'));
let server: BlobsServer;
let address: string;
let stores = 0;

/**
 * Whether the sandbox's folder keeps `a` and `A` apart. The sandbox keeps each blob in a file, so
 * on a case-insensitive disk (macOS, Windows) `rules:a` and `rules:A` are one blob. Netlify Blobs
 * itself, and the Linux disks of CI, keep them apart.
 */
async function keepsCaseApart(folder: string): Promise<boolean> {
	await writeFile(join(folder, 'case-check'), '');
	try {
		await access(join(folder, 'CASE-CHECK'));
		return false;
	} catch {
		return true;
	} finally {
		await rm(join(folder, 'case-check'));
	}
}

const caseSensitive = await keepsCaseApart(directory);

beforeAll(async () => {
	server = new BlobsServer({ directory, token: TOKEN, logger: () => undefined });
	address = `http://127.0.0.1:${String((await server.start()).port)}`;
});

afterAll(async () => {
	await server.stop();
	await rm(directory, { recursive: true, force: true });
});

function sandboxStore(name: string): Store {
	return getStore({ name, siteID: SITE_ID, token: TOKEN, edgeURL: address, uncachedEdgeURL: address });
}

storageContract(
	'netlifyBlobs() in the local sandbox',
	() => {
		// A store of its own for each test, which starts empty.
		stores += 1;
		const name = `contract-${String(stores)}`;
		return {
			storage: netlifyBlobs(sandboxStore(name)),
			twin: { ...netlifyBlobs(sandboxStore(name)), name: 'netlify-blobs (twin)' },
			cleanup: async () => {
				await sandboxStore(name).deleteAll();
			},
		};
	},
	{ shared: true, caseSensitive },
);

describe('netlifyBlobs()', () => {
	test('is named netlify-blobs', () => {
		expect(netlifyBlobs(sandboxStore('name')).name).toBe('netlify-blobs');
	});

	test('takes a store from getStore() as it is', () => {
		// Compiles only while a store from @netlify/blobs fits NetlifyBlobsStoreLike.
		const fromStore: (store: Store) => Storage = netlifyBlobs;
		expect(fromStore).toBe(netlifyBlobs);
	});

	test('reads with strong consistency, even from a store made eventual', async () => {
		// On Netlify, the client reads through the edge: the cached edge URL for eventual reads, the
		// uncached one for strong reads. Here both are the sandbox, under two host names.
		const reached: string[] = [];
		const store = getStore({
			name: 'consistency',
			siteID: SITE_ID,
			token: TOKEN,
			edgeURL: address.replace('127.0.0.1', 'localhost'),
			uncachedEdgeURL: address,
			consistency: 'eventual',
			fetch: (input, init) => {
				const request = new Request(input, init);
				reached.push(`${request.method} ${new URL(request.url).hostname}`);
				return fetch(request);
			},
		});
		const storage = netlifyBlobs(store);
		await storage.set('version', 'abc');
		reached.length = 0;
		expect(await storage.get('version')).toBe('abc');
		expect(await storage.get('missing')).toBeNull();
		expect(reached).toEqual(['GET 127.0.0.1', 'GET 127.0.0.1']);
	});

	test.each([
		['undefined', undefined],
		['null', null],
		['a store name', 'wpdoctor-redirect-sync'],
		['an object without the methods', { get: () => null }],
	])('refuses %s', (_name, value) => {
		expect(() => netlifyBlobs(value as unknown as NetlifyBlobsStoreLike)).toThrow(
			new TypeError(
				"netlifyBlobs() takes a Netlify Blobs store, such as getStore({ name: 'wpdoctor-redirect-sync', consistency: 'strong' }) from @netlify/blobs.",
			),
		);
	});

	test('asks Blobs for every page, and no prefix for an empty one', async () => {
		const asked: unknown[] = [];
		const store: NetlifyBlobsStoreLike = {
			get: () => Promise.resolve(null),
			set: () => Promise.resolve(),
			delete: () => Promise.resolve(),
			list: (options) => {
				asked.push(options);
				return Promise.resolve({ blobs: [{ key: 'rules:a' }] });
			},
		};
		expect(await netlifyBlobs(store).list('')).toEqual(['rules:a']);
		expect(await netlifyBlobs(store).list('rules:')).toEqual(['rules:a']);
		// With `paginate: true`, Blobs would give one page at a time instead of every page.
		expect(asked).toEqual([{}, { prefix: 'rules:' }]);
	});

	test('refuses a key before Blobs sees it, and passes Blobs errors on', async () => {
		const calls: string[] = [];
		const failing: NetlifyBlobsStoreLike = {
			get: (key) => {
				calls.push(key);
				return Promise.reject(new Error('Netlify Blobs has failed to perform a read'));
			},
			set: () => Promise.reject(new Error('no write')),
			delete: () => Promise.reject(new Error('no delete')),
			list: () => Promise.reject(new Error('no list')),
		};
		const storage = netlifyBlobs(failing);
		await expect(storage.get('rules/1')).rejects.toThrow(TypeError);
		await expect(storage.list('a b')).rejects.toThrow(TypeError);
		expect(calls).toEqual([]);
		await expect(storage.get('version')).rejects.toThrow('Netlify Blobs has failed to perform a read');
		await expect(storage.set('version', 'x')).rejects.toThrow('no write');
		await expect(storage.delete('version')).rejects.toThrow('no delete');
		await expect(storage.list('')).rejects.toThrow('no list');
	});
});
