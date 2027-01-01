/**
 * @wpdoctor/astro-redirect-sync
 *
 * Applies the WordPress Redirection plugin's rules in an Astro site, kept in sync by the WPDoctor
 * Redirection Sync for Astro plugin. This module is for `astro.config.mjs`: the integration and the
 * `storage` option's values. The redirects themselves are in `@wpdoctor/astro-redirect-sync/runtime`;
 * the matcher, which needs no Astro, is in `@wpdoctor/astro-redirect-sync/matcher`.
 */
export { default, type RedirectSyncOptions } from './integration/index.js';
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
export { DEFAULT_SYNC_PATH, SECRET_VARIABLE } from './runtime/sync.js';
export { WORDPRESS_URL_VARIABLE, type ExcludePattern } from './runtime/settings.js';
