/**
 * The `cloudflareKV()` adapter: a Workers KV namespace.
 */
import { assertStorageKey, assertStoragePrefix, later, type Storage } from './storage.js';

/** One page of `KVNamespace.list()`. */
export interface KVListPage {
	readonly keys: readonly { readonly name: string }[];
	readonly list_complete: boolean;
	readonly cursor?: string;
}

/**
 * The part of a Workers KV namespace the adapter uses. A `KVNamespace` binding fits it. It is
 * described here, so the core imports nothing from Cloudflare and builds for any platform.
 */
export interface KVNamespaceLike {
	get(key: string, type: 'text'): Promise<string | null>;
	put(key: string, value: string): Promise<void>;
	delete(key: string): Promise<void>;
	list(options: { prefix?: string; cursor?: string }): Promise<KVListPage>;
}

function isKVNamespace(value: unknown): value is KVNamespaceLike {
	if (typeof value !== 'object' || value === null) {
		return false;
	}
	const methods = value as Record<string, unknown>;
	return ['get', 'put', 'delete', 'list'].every((method) => typeof methods[method] === 'function');
}

function whatItIs(value: unknown): string {
	if (value === null || value === undefined) {
		return String(value);
	}
	return typeof value === 'object' ? 'an object without the get, put, delete and list of a KV namespace' : typeof value;
}

/**
 * Keeps the store in a Workers KV namespace, which every location of a Worker shares.
 *
 * Pass the binding itself: in a Worker, `env.REDIRECTS` from `import { env } from
 * 'cloudflare:workers'`. The integration's `cloudflareKV({ binding })` looks the binding up for
 * you; this adapter takes the namespace so it never imports `cloudflare:workers`.
 *
 * What KV does, and what callers allow for:
 *
 * - A write reaches other locations within about 60 seconds, and a location may serve a value it
 *   read up to 60 seconds before. Write a value before the key that points at it.
 * - One write per second to the same key. More is refused with an error.
 * - `list()` gives at most 1,000 keys a page; the adapter reads every page.
 *
 * @throws {TypeError} When `namespace` isn't a KV namespace, as when a binding is missing.
 */
export function cloudflareKV(namespace: KVNamespaceLike): Storage {
	if (!isKVNamespace(namespace)) {
		throw new TypeError(
			`cloudflareKV() takes a Workers KV namespace, such as env.REDIRECTS, and got ${whatItIs(namespace)}. Check that the binding is declared for this Worker.`,
		);
	}
	return {
		name: 'cloudflare-kv',
		get(key) {
			return later(() => {
				assertStorageKey(key);
				return namespace.get(key, 'text');
			});
		},
		set(key, value) {
			return later(() => {
				assertStorageKey(key);
				return namespace.put(key, value);
			});
		},
		delete(key) {
			return later(() => {
				assertStorageKey(key);
				return namespace.delete(key);
			});
		},
		list(prefix) {
			return later(async () => {
				assertStoragePrefix(prefix);
				const keys: string[] = [];
				let cursor: string | undefined;
				for (;;) {
					const page = await namespace.list({
						...(prefix === '' ? {} : { prefix }),
						...(cursor === undefined ? {} : { cursor }),
					});
					keys.push(...page.keys.map((key) => key.name));
					if (page.list_complete) {
						return keys;
					}
					if (page.cursor === undefined || page.cursor === '') {
						throw new Error('Workers KV gave a page of keys that is not the last, and no cursor to the next.');
					}
					cursor = page.cursor;
				}
			});
		},
	};
}
