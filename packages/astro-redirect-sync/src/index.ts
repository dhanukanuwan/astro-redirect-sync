/**
 * @wpdoctor/astro-redirect-sync
 *
 * Applies the WordPress Redirection plugin's rules in Astro middleware.
 * The integration arrives in Phase 3; the matcher and the `storage` option's values are here now.
 */
export * from './matcher/index.js';
export {
	DEFAULT_BLOBS_STORE,
	MAX_KEY_PREFIX_LENGTH,
	cloudflareKV,
	memory,
	netlifyBlobs,
	redis,
	unstorage,
	upstash,
	type CloudflareKVOptions,
	type NetlifyBlobsOptions,
	type RedisOptions,
	type UnstorageDriverConfig,
	type UpstashOptions,
} from './storage/descriptors.js';
export type { StorageContext, StorageDescriptor, StorageFactory } from './storage/descriptor.js';
