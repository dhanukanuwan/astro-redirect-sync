/**
 * The integration's options: checked when `astro.config.mjs` is loaded, so a mistake stops the
 * build with a message instead of reaching a deployed site.
 */
import { z } from 'astro/zod';
import { DEFAULT_REDIRECT_BY, isExcludePattern, isRedirectBy } from '../runtime/middleware.js';
import type { ExcludePattern } from '../runtime/settings.js';
import { DEFAULT_CHECK_INTERVAL } from '../runtime/store.js';
import { DEFAULT_SYNC_PATH } from '../runtime/sync.js';
import type { StorageDescriptor } from '../storage/descriptor.js';
import { memory } from '../storage/descriptors.js';

/** The longest sync path, as `contract/notify.json` gives it (`syncPath.max`). */
export const MAX_SYNC_PATH_LENGTH = 200;

/**
 * A sync path, as `contract/notify.json` describes it: `/` and one or more segments of
 * `A–Z a–z 0–9 . _ ~ -`, none of them `.` or `..`, and no trailing slash.
 */
const SYNC_PATH = /^(?:\/(?!\.\.?(?:\/|$))[A-Za-z0-9._~-]+)+$/;

/** Whether a sync path is one both sides accept. */
export function isSyncPath(value: string): boolean {
	return value.length <= MAX_SYNC_PATH_LENGTH && SYNC_PATH.test(value);
}

export interface RedirectSyncOptions {
	/** The WordPress site's address, such as `https://cms.example.com`. */
	wordpressUrl: string;
	/**
	 * The REST API's root, when it isn't `{wordpressUrl}/wp-json/`: for example
	 * `https://cms.example.com/?rest_route=/` for a site without pretty permalinks.
	 */
	restUrl?: string | undefined;
	/** Where the rules are kept: `memory()`, `cloudflareKV()`, `redis()` and the rest. Default: `memory()`. */
	storage?: StorageDescriptor | undefined;
	/**
	 * Where the sync route answers, under the site's `base`: the same path as the WordPress
	 * plugin's Sync path setting. Default: `/_wpdoctor/redirect-sync`.
	 */
	syncPath?: string | undefined;
	/**
	 * Paths the middleware leaves alone, besides Astro's own and the sync route: a path such as
	 * `/api`, for it and every path below it, or a regular expression tested against the path.
	 */
	exclude?: ExcludePattern[] | undefined;
	/**
	 * When no rule matches a request with a query string, try again without its extra parameters,
	 * and carry them to the target. Default: false, as in WordPress.
	 */
	forwardQueryOnMiss?: boolean | undefined;
	/** The `X-Redirect-By` header's value, or false for none. Default: `redirection`. */
	redirectBy?: string | false | undefined;
	/** Seconds between each server instance's checks of the store for new rules. Default: 30. */
	checkInterval?: number | undefined;
	/** Seconds between checks with WordPress itself, for stores no notify reaches. Default: none. */
	pollInterval?: number | undefined;
	/**
	 * `'pre'`: the integration adds its middleware before the site's. `false`: the site places
	 * `redirectMiddleware()` from `@wpdoctor/astro-redirect-sync/runtime` itself. Default: `'pre'`.
	 */
	middleware?: 'pre' | false | undefined;
}

/** The options with their defaults filled in. */
export interface ResolvedOptions {
	wordpressUrl: string;
	restUrl: string | undefined;
	storage: StorageDescriptor;
	syncPath: string;
	exclude: ExcludePattern[];
	forwardQueryOnMiss: boolean;
	redirectBy: string | false;
	checkInterval: number;
	pollInterval: number | undefined;
	middleware: 'pre' | false;
}

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Whether a value comes through JSON as it is: the storage config is written into the bundle. */
function isJson(value: unknown): boolean {
	if (value === null || typeof value === 'string' || typeof value === 'boolean') {
		return true;
	}
	if (typeof value === 'number') {
		return Number.isFinite(value);
	}
	if (Array.isArray(value)) {
		return value.every(isJson);
	}
	return isObject(value) && Object.getPrototypeOf(value) === Object.prototype && Object.values(value).every(isJson);
}

function isDescriptor(value: unknown): value is StorageDescriptor {
	if (!isObject(value)) {
		return false;
	}
	const { entrypoint, config, type } = value;
	return (
		((typeof entrypoint === 'string' && entrypoint !== '') || entrypoint instanceof URL) &&
		(config === undefined || (isObject(config) && isJson(config))) &&
		(type === undefined || type === 'storage' || type === 'unstorage')
	);
}

/** An http or https URL without credentials, which would be written into the server bundle. */
function webUrl(name: string) {
	const message = `${name} is the address of the WordPress site, starting with https:// or http://, without a user name or password`;
	return z.string({ error: message }).refine(
		(value) => {
			try {
				const url = new URL(value);
				return (url.protocol === 'https:' || url.protocol === 'http:') && url.username === '' && url.password === '';
			} catch {
				return false;
			}
		},
		{ error: message },
	);
}

const schema = z.strictObject({
	wordpressUrl: webUrl('wordpressUrl'),
	restUrl: webUrl('restUrl').optional(),
	storage: z
		.custom<StorageDescriptor>(isDescriptor, {
			error:
				'storage takes memory(), cloudflareKV(), netlifyBlobs(), redis(), upstash() or unstorage() from @wpdoctor/astro-redirect-sync, or { entrypoint, config } for a module of your own, with config that JSON can hold',
		})
		.optional(),
	syncPath: z
		.string({ error: 'syncPath is a path, such as /_wpdoctor/redirect-sync' })
		.refine(isSyncPath, {
			error: `syncPath is "/" and one or more segments of A–Z, a–z, 0–9, ".", "_", "~" and "-", none of them "." or "..", with no trailing "/", up to ${String(MAX_SYNC_PATH_LENGTH)} characters, such as ${DEFAULT_SYNC_PATH}: the same path as the WordPress plugin's Sync path setting`,
		})
		.optional(),
	exclude: z
		.array(
			z.custom<ExcludePattern>(isExcludePattern, {
				error: 'exclude takes paths that start with "/", and regular expressions',
			}),
		)
		.optional(),
	forwardQueryOnMiss: z.boolean({ error: 'forwardQueryOnMiss is true or false' }).optional(),
	redirectBy: z
		.custom<string | false>(isRedirectBy, {
			error: 'redirectBy is the X-Redirect-By header’s value, in visible ASCII characters, or false for no header',
		})
		.optional(),
	checkInterval: z.number({ error: 'checkInterval is a number of seconds' }).positive().optional(),
	pollInterval: z.number({ error: 'pollInterval is a number of seconds' }).positive().optional(),
	middleware: z.union([z.literal('pre'), z.literal(false)], { error: "middleware is 'pre' or false" }).optional(),
});

/**
 * Checks the options and fills in the defaults.
 *
 * @throws {TypeError} Naming every option that is wrong, and what it takes.
 */
export function resolveOptions(options: unknown): ResolvedOptions {
	if (isObject(options) && 'transformLocation' in options) {
		throw new TypeError(
			'redirectSync() has no transformLocation option: a function can’t cross from astro.config.mjs into the server bundle. Set middleware: false, and pass transformLocation to redirectMiddleware() from @wpdoctor/astro-redirect-sync/runtime in src/middleware.ts.',
		);
	}
	const result = schema.safeParse(options ?? {});
	if (!result.success) {
		const problems = result.error.issues.map((issue) =>
			issue.path.length === 0 ? issue.message : `${issue.path.join('.')}: ${issue.message}`,
		);
		throw new TypeError(`redirectSync() options: ${problems.join('; ')}.`);
	}
	const given = result.data;
	return {
		wordpressUrl: given.wordpressUrl,
		restUrl: given.restUrl,
		storage: given.storage ?? memory(),
		syncPath: given.syncPath ?? DEFAULT_SYNC_PATH,
		exclude: given.exclude ?? [],
		forwardQueryOnMiss: given.forwardQueryOnMiss ?? false,
		redirectBy: given.redirectBy ?? DEFAULT_REDIRECT_BY,
		checkInterval: given.checkInterval ?? DEFAULT_CHECK_INTERVAL,
		pollInterval: given.pollInterval,
		middleware: given.middleware ?? 'pre',
	};
}
