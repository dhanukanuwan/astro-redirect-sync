/**
 * What the integration hands the server bundle: its options, checked and made serializable, since
 * `astro.config.mjs` runs at build time and the bundle may run in a Worker or a function.
 */

import type { TrailingSlash } from './trailing-slash.js';

/** A path to leave alone: the path itself and every path below it, or a pattern. */
export type Exclusion = { path: string } | { pattern: string; flags: string };

/**
 * The server environment variable with the WordPress site's address, for a site that leaves the
 * `wordpressUrl` option out. Read at runtime, so each environment can have its own.
 */
export const WORDPRESS_URL_VARIABLE = 'WPDOCTOR_WORDPRESS_URL';

/**
 * Whether a value is a WordPress site's address as the options and WPDOCTOR_WORDPRESS_URL take it:
 * an http or https URL without a user name or password.
 */
export function isWordPressUrl(value: string): boolean {
	try {
		const url = new URL(value);
		return (url.protocol === 'https:' || url.protocol === 'http:') && url.username === '' && url.password === '';
	} catch {
		return false;
	}
}

/** The settings the integration writes into the server bundle. */
export interface RuntimeSettings {
	/** The WordPress site's address, or undefined to read it from WPDOCTOR_WORDPRESS_URL. */
	wordpressUrl?: string | undefined;
	/** The REST API's root, when it isn't `{wordpressUrl}/wp-json/`. */
	restUrl?: string | undefined;
	/** Paths the middleware never redirects: Astro's own, the sync route's, and the site's. */
	exclude: Exclusion[];
	/** Retries a request without its extra query parameters when nothing matched. */
	forwardQueryOnMiss: boolean;
	/** The `X-Redirect-By` header's value, or false for none. */
	redirectBy: string | false;
	/** Seconds between checks of the store's version key. */
	checkInterval: number;
	/** Seconds between checks with WordPress itself, or undefined for none. */
	pollInterval?: number | undefined;
	/** The site's `trailingSlash` setting, which decides the paths Astro redirects itself. */
	trailingSlash: TrailingSlash;
}

/** A path, or a regular expression tested against the path, as the `exclude` options take them. */
export type ExcludePattern = string | RegExp;

/** The serializable form of an `exclude` entry. A pattern loses `g` and `y`, which keep state. */
export function toExclusion(entry: ExcludePattern): Exclusion {
	return typeof entry === 'string'
		? { path: entry }
		: { pattern: entry.source, flags: entry.flags.replace(/[gy]/g, '') };
}

/** Whether a path is excluded: it is one of the paths or below one, or a pattern matches it. */
export type ExclusionTest = (pathname: string) => boolean;

/**
 * Turns exclusions into a test of a request's path, as requested (percent-encoded). A path such
 * as `/api` excludes `/api` and every path below `/api/`, but not `/apis`; with a trailing slash,
 * `/api/` excludes only the paths below it.
 */
export function exclusionTest(exclusions: readonly Exclusion[]): ExclusionTest {
	const paths = exclusions.flatMap((entry) => ('path' in entry ? [entry.path] : []));
	const patterns = exclusions.flatMap((entry) => ('pattern' in entry ? [new RegExp(entry.pattern, entry.flags)] : []));
	return (pathname) =>
		paths.some((path) => pathname === path || pathname.startsWith(path.endsWith('/') ? path : `${path}/`)) ||
		patterns.some((pattern) => pattern.test(pathname));
}
