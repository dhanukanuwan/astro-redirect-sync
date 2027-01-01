/**
 * The module behind `cloudflareKV({ binding })`: the only one in this package that imports
 * `cloudflare:workers`, so only a build that chose Workers KV loads it (A4: a Node build fails on
 * any import of it it can reach).
 */
import { env } from 'cloudflare:workers';
import { cloudflareKV, type KVNamespaceLike } from '@wpdoctor/astro-redirect-sync-core';
import type { StorageFactory } from '../descriptor.js';

export interface CloudflareKVConfig {
	binding: string;
}

const createCloudflareKV: StorageFactory<CloudflareKVConfig> = ({ binding }) => {
	const namespace = (env as Record<string, unknown>)[binding];
	if (namespace === undefined) {
		throw new TypeError(
			`This Worker has no binding named ${binding}. Declare the KV namespace in cloudflare.config.ts with bindings.kv(), or name another binding in cloudflareKV({ binding }).`,
		);
	}
	return cloudflareKV(namespace as KVNamespaceLike);
};

export default createCloudflareKV;
