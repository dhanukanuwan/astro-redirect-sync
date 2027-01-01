/**
 * The `netlifyBlobs()` adapter: a Netlify Blobs store.
 */
import { assertStorageKey, assertStoragePrefix, later, type Storage } from './storage.js';

/**
 * The part of a Netlify Blobs store the adapter uses: what `getStore()` from `@netlify/blobs`
 * gives. It is described here, so the core imports nothing from Netlify and builds for any
 * platform.
 */
export interface NetlifyBlobsStoreLike {
	get(key: string, options: { type: 'text'; consistency: 'strong' }): Promise<string | null>;
	set(key: string, value: string): Promise<unknown>;
	delete(key: string): Promise<void>;
	list(options: { prefix?: string }): Promise<{ blobs: readonly { readonly key: string }[] }>;
}

function isBlobsStore(value: unknown): value is NetlifyBlobsStoreLike {
	if (typeof value !== 'object' || value === null) {
		return false;
	}
	const methods = value as Record<string, unknown>;
	return ['get', 'set', 'delete', 'list'].every((method) => typeof methods[method] === 'function');
}

/**
 * Keeps the store in Netlify Blobs, which every function and edge function of a site shares. Pass
 * a store: `getStore({ name: 'wpdoctor-redirect-sync', consistency: 'strong' })` from
 * `@netlify/blobs`. The integration's `netlifyBlobs({ name })` makes it for you.
 *
 * Every read is strongly consistent, whatever the store was made with, so an instance never acts
 * on a version key older than the last write. Netlify gives functions and edge functions what a
 * strong read needs; outside Netlify, a store made with `apiURL` reads from the API, which is
 * always current.
 *
 * `list()` reads every page.
 *
 * @throws {TypeError} When `store` isn't a Netlify Blobs store.
 */
export function netlifyBlobs(store: NetlifyBlobsStoreLike): Storage {
	if (!isBlobsStore(store)) {
		throw new TypeError(
			"netlifyBlobs() takes a Netlify Blobs store, such as getStore({ name: 'wpdoctor-redirect-sync', consistency: 'strong' }) from @netlify/blobs.",
		);
	}
	return {
		name: 'netlify-blobs',
		get(key) {
			return later(async () => {
				assertStorageKey(key);
				// Blobs' types say a text read gives a string; a missing key gives null.
				const value: unknown = await store.get(key, { type: 'text', consistency: 'strong' });
				return typeof value === 'string' ? value : null;
			});
		},
		set(key, value) {
			return later(async () => {
				assertStorageKey(key);
				await store.set(key, value);
			});
		},
		delete(key) {
			return later(() => {
				assertStorageKey(key);
				return store.delete(key);
			});
		},
		list(prefix) {
			return later(async () => {
				assertStoragePrefix(prefix);
				// Without `paginate`, Blobs reads every page and joins them.
				const { blobs } = await store.list(prefix === '' ? {} : { prefix });
				return blobs.map((blob) => blob.key);
			});
		},
	};
}
