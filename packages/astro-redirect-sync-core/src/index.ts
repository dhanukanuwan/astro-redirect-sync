/**
 * @wpdoctor/astro-redirect-sync-core
 *
 * Shared core for WPDoctor's Astro integrations for headless WordPress: request signing, the
 * WordPress client and the storage interface with its adapters. It uses only web APIs (Web
 * Crypto, `fetch`), so it runs on Node, Workers and Deno.
 */
export {
	MIN_SECRET_LENGTH,
	SIGNATURE_HEADER,
	SIGNATURE_WINDOW,
	TIMESTAMP_HEADER,
	isUsableSecret,
	sign,
	signature,
	signingMessage,
	verify,
	type ReceivedRequest,
	type SignatureHeaders,
	type SigningRequest,
	type Verification,
} from './signing.js';
export {
	WordPressError,
	wordpressClient,
	type ApplicationPasswordAuth,
	type GetOptions,
	type GetResult,
	type Payload,
	type PostResult,
	type SecretAuth,
	type WordPressClient,
	type WordPressClientOptions,
	type WordPressErrorDetails,
	type WordPressErrorKind,
} from './client.js';
export {
	MAX_STORAGE_KEY_LENGTH,
	assertStorageKey,
	assertStoragePrefix,
	isStorageKey,
	type Storage,
} from './storage/storage.js';
export { memory } from './storage/memory.js';
export { cloudflareKV, type KVListPage, type KVNamespaceLike } from './storage/cloudflare-kv.js';
export { netlifyBlobs, type NetlifyBlobsStoreLike } from './storage/netlify-blobs.js';
export { unstorage, type UnstorageDriverLike } from './storage/unstorage.js';
export {
	redis,
	type IORedisClientLike,
	type NodeRedisClientLike,
	type RedisClientLike,
	type RedisOptions,
	type UpstashClientLike,
} from './storage/redis.js';
