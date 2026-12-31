/**
 * The values the integration's `storage` option takes, made in `astro.config.mjs`. Each gives a
 * {@link StorageDescriptor}: the module the server bundle imports to make the store, and the
 * settings it is given. None reads a credential here; the modules read them from the environment
 * at runtime.
 */
import type { StorageDescriptor } from './descriptor.js';

const PACKAGE = '@wpdoctor/astro-redirect-sync';

/** The Netlify Blobs store `netlifyBlobs()` uses unless told another. */
export const DEFAULT_BLOBS_STORE = 'wpdoctor-redirect-sync';

/** The longest `keyPrefix`, so the integration's own keys still fit. */
export const MAX_KEY_PREFIX_LENGTH = 100;

const VARIABLE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const KEY_CHARACTERS = /^[A-Za-z0-9:._-]*$/;

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Refuses an environment variable's name, and above all a URL or token in its place. */
function assertVariable(value: unknown, what: string): asserts value is string {
	// A URL, a token (base64 ends in "="), or anything longer than a variable's name would be.
	if (typeof value === 'string' && (/[:/=+]/.test(value) || value.length > 64)) {
		throw new TypeError(
			`${what} is the name of the environment variable that holds it, not the value: credentials never go in astro.config.mjs, because its settings are written into the server bundle.`,
		);
	}
	if (typeof value !== 'string' || !VARIABLE.test(value)) {
		throw new TypeError(`${what} is the name of an environment variable, such as REDIS_URL: ${JSON.stringify(value)}`);
	}
}

function assertKeyPrefix(value: unknown, where: string): asserts value is string {
	if (typeof value !== 'string' || value.length > MAX_KEY_PREFIX_LENGTH || !KEY_CHARACTERS.test(value)) {
		throw new TypeError(
			`${where} keyPrefix is up to ${String(MAX_KEY_PREFIX_LENGTH)} characters of A–Z, a–z, 0–9, ":", ".", "_" and "-", such as "site-a:": ${JSON.stringify(value)}`,
		);
	}
}

/**
 * Keeps the rules in this server's memory. Right for one Node server. With several instances,
 * only the one that gets the notify learns of it: set `pollInterval`, or use a shared store.
 */
export function memory(): StorageDescriptor {
	return { entrypoint: `${PACKAGE}/storage/memory`, config: {} };
}

export interface CloudflareKVOptions {
	/** The KV namespace's binding, as declared with `bindings.kv()` in `cloudflare.config.ts`. */
	binding: string;
}

/**
 * Keeps the rules in a Workers KV namespace. The binding is looked up by name at runtime, in the
 * only module of this package that imports `cloudflare:workers`.
 */
export function cloudflareKV(options: CloudflareKVOptions): StorageDescriptor {
	const binding: unknown = isObject(options) ? options.binding : undefined;
	if (typeof binding !== 'string' || !VARIABLE.test(binding)) {
		throw new TypeError(
			`cloudflareKV() takes the name of a KV binding, such as cloudflareKV({ binding: 'REDIRECTS' }): ${JSON.stringify(binding)}`,
		);
	}
	return { entrypoint: `${PACKAGE}/storage/cloudflare-kv`, config: { binding } };
}

export interface NetlifyBlobsOptions {
	/** The store's name. Default: `wpdoctor-redirect-sync`. */
	name?: string;
}

/**
 * Keeps the rules in a Netlify Blobs store of the site, read with strong consistency. Netlify
 * gives functions and edge functions the credentials.
 */
export function netlifyBlobs(options: NetlifyBlobsOptions = {}): StorageDescriptor {
	const name: unknown = isObject(options) ? (options.name ?? DEFAULT_BLOBS_STORE) : undefined;
	if (typeof name !== 'string' || name === '' || name.includes('/') || new TextEncoder().encode(name).length > 64) {
		throw new TypeError(`netlifyBlobs() takes a store name of 1–64 bytes without "/": ${JSON.stringify(name)}`);
	}
	return { entrypoint: `${PACKAGE}/storage/netlify-blobs`, config: { name } };
}

export interface RedisOptions {
	/** The environment variable that holds the database's URL. Default: `REDIS_URL`. */
	urlEnv?: string;
	/** Put before every key, so sites can share one database, such as `site-a:`. Default: none. */
	keyPrefix?: string;
}

/**
 * Keeps the rules in Redis, through `redis` (node-redis), which the site installs. The URL is read
 * from the environment at runtime.
 */
export function redis(options: RedisOptions = {}): StorageDescriptor {
	const { urlEnv = 'REDIS_URL', keyPrefix = '' } = isObject(options) ? options : {};
	assertVariable(urlEnv, 'redis() urlEnv');
	assertKeyPrefix(keyPrefix, 'redis()');
	return { entrypoint: `${PACKAGE}/storage/redis`, config: { urlEnv, keyPrefix } };
}

export interface UpstashOptions {
	/**
	 * The environment variable that holds the REST URL. Default: `UPSTASH_REDIS_REST_URL`, then
	 * `KV_REST_API_URL`, which Vercel's Upstash integration sets.
	 */
	urlEnv?: string;
	/** The variable that holds the token. Default: `UPSTASH_REDIS_REST_TOKEN`, then `KV_REST_API_TOKEN`. */
	tokenEnv?: string;
	/** Put before every key, so sites can share one database, such as `site-a:`. Default: none. */
	keyPrefix?: string;
}

/**
 * Keeps the rules in Upstash Redis, over HTTP, through `@upstash/redis`, which the site installs.
 * Works on Workers and edge functions too.
 */
export function upstash(options: UpstashOptions = {}): StorageDescriptor {
	const { urlEnv, tokenEnv, keyPrefix = '' } = isObject(options) ? options : {};
	if (urlEnv !== undefined) {
		assertVariable(urlEnv, 'upstash() urlEnv');
	}
	if (tokenEnv !== undefined) {
		assertVariable(tokenEnv, 'upstash() tokenEnv');
	}
	assertKeyPrefix(keyPrefix, 'upstash()');
	return {
		entrypoint: `${PACKAGE}/storage/upstash`,
		config: { ...(urlEnv === undefined ? {} : { urlEnv }), ...(tokenEnv === undefined ? {} : { tokenEnv }), keyPrefix },
	};
}

/** What Astro's `sessionDrivers.*` from `astro/config` give: an unstorage driver's module and options. */
export interface UnstorageDriverConfig {
	entrypoint: string | URL;
	config?: Record<string, unknown> | undefined;
}

/**
 * Keeps the rules in an unstorage driver, given as Astro's session drivers are:
 * `unstorage(sessionDrivers.fsLite({ base: '.redirects' }))`. The driver's options are written into
 * the server bundle, as they are for sessions, so read credentials in a module of your own instead.
 *
 * Workers KV through `sessionDrivers.cloudflareKVBinding()` is refused: the driver looks the
 * binding up where Astro 7 doesn't put it. Use `cloudflareKV({ binding })`.
 */
export function unstorage(driver: UnstorageDriverConfig): StorageDescriptor {
	const entrypoint: unknown = isObject(driver) ? driver.entrypoint : undefined;
	const config: unknown = isObject(driver) ? driver.config : undefined;
	if (!((typeof entrypoint === 'string' && entrypoint !== '') || entrypoint instanceof URL)) {
		throw new TypeError(
			"unstorage() takes an unstorage driver as Astro's session drivers give one, such as unstorage(sessionDrivers.fsLite({ base: '.redirects' })).",
		);
	}
	if (config !== undefined && !isObject(config)) {
		throw new TypeError(`unstorage() takes a driver whose config is an object: ${JSON.stringify(config)}`);
	}
	if (String(entrypoint).includes('cloudflare-kv-binding')) {
		throw new TypeError(
			"unstorage() can't use the cloudflareKVBinding driver: it looks the binding up on globalThis, where Astro 7 doesn't put it. Use cloudflareKV({ binding }) from @wpdoctor/astro-redirect-sync.",
		);
	}
	return { entrypoint, config: config ?? {}, type: 'unstorage' };
}
