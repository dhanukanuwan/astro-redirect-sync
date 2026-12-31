/**
 * The middleware that answers a request with its redirect, as WordPress would, before the site
 * renders anything.
 */
import type { MiddlewareHandler } from 'astro';
import { matchRule, type RuleIndex, type RuleMatch } from '../matcher/index.js';
import { exclusionTest, toExclusion, type ExcludePattern, type ExclusionTest } from './settings.js';

/** The `X-Redirect-By` header's value unless told another: the one the Redirection plugin sends. */
export const DEFAULT_REDIRECT_BY = 'redirection';

/**
 * Changes where a redirect points before it is sent, such as from WordPress's host to the site's.
 * Given the location as WordPress would send it (possibly empty), the request's URL, and the
 * match.
 */
export type TransformLocation = (location: string, url: URL, match: RuleMatch) => string | URL | Promise<string | URL>;

export interface RedirectMiddlewareOptions {
	/**
	 * More paths to leave alone, besides the integration's: a path, for it and every path below it
	 * (`/api` leaves `/api` and `/api/…` alone), or a regular expression tested against the path.
	 */
	exclude?: readonly ExcludePattern[] | undefined;
	/** Changes each redirect's location before it is sent. */
	transformLocation?: TransformLocation | undefined;
	/** The `X-Redirect-By` header's value, or false for none. Default: the integration's. */
	redirectBy?: string | false | undefined;
	/** Retries a request without its extra query parameters. Default: the integration's. */
	forwardQueryOnMiss?: boolean | undefined;
}

/** What the integration's settings give the middleware unless its options say otherwise. */
export interface MiddlewareDefaults {
	excluded: ExclusionTest;
	forwardQueryOnMiss: boolean;
	redirectBy: string | false;
}

/** A header value: visible ASCII, spaces and tabs, not empty. */
const HEADER_VALUE = /^[\t\x20-\x7e]+$/;

/** Checks `redirectBy`, as the integration and `redirectMiddleware()` take it. */
export function isRedirectBy(value: unknown): value is string | false {
	return value === false || (typeof value === 'string' && HEADER_VALUE.test(value));
}

/** Checks an `exclude` entry, as the integration and `redirectMiddleware()` take it. */
export function isExcludePattern(value: unknown): value is ExcludePattern {
	return value instanceof RegExp || (typeof value === 'string' && value.startsWith('/'));
}

/** Refuses options a site's own code got wrong, when it makes the middleware rather than later. */
function checkOptions(options: RedirectMiddlewareOptions): void {
	const { exclude, transformLocation, redirectBy, forwardQueryOnMiss } = options;
	if (exclude !== undefined && !(Array.isArray(exclude) && exclude.every(isExcludePattern))) {
		throw new TypeError(
			`redirectMiddleware() takes exclude as a list of paths that start with "/" and regular expressions: ${String(exclude)}`,
		);
	}
	if (transformLocation !== undefined && typeof transformLocation !== 'function') {
		throw new TypeError('redirectMiddleware() takes transformLocation as a function.');
	}
	if (redirectBy !== undefined && !isRedirectBy(redirectBy)) {
		throw new TypeError(
			`redirectMiddleware() takes redirectBy as a header value of visible ASCII characters, or false for no header: ${JSON.stringify(redirectBy)}`,
		);
	}
	if (forwardQueryOnMiss !== undefined && typeof forwardQueryOnMiss !== 'boolean') {
		throw new TypeError('redirectMiddleware() takes forwardQueryOnMiss as true or false.');
	}
}

/**
 * Makes the redirect middleware. For each request it isn't told to leave alone, it finds the rule
 * that matches the path and query as requested, and answers with the rule's status and the
 * location, as WordPress sends it: an empty location is sent as an empty `Location` header, as
 * WordPress does, unless `transformLocation` replaces it. Without a match, or without rules yet,
 * the request goes on to the site.
 *
 * Prerendered pages are left alone: their middleware runs at build time, without the store.
 *
 * @param index The rules for a request, given its `locals`.
 * @throws {TypeError} When an option is invalid.
 */
export function createRedirectMiddleware(
	index: (locals: unknown) => Promise<RuleIndex | null>,
	defaults: MiddlewareDefaults,
	options: RedirectMiddlewareOptions = {},
): MiddlewareHandler {
	checkOptions(options);
	const extra = exclusionTest((options.exclude ?? []).map(toExclusion));
	const forwardQueryOnMiss = options.forwardQueryOnMiss ?? defaults.forwardQueryOnMiss;
	const redirectBy = options.redirectBy ?? defaults.redirectBy;
	const { transformLocation } = options;

	return async (context, next) => {
		const url = new URL(context.request.url);
		if (context.isPrerendered || defaults.excluded(url.pathname) || extra(url.pathname)) {
			return next();
		}
		const rules = await index(context.locals);
		const match = rules === null ? null : matchRule(rules, url.pathname + url.search, { forwardQueryOnMiss });
		if (match === null) {
			return next();
		}
		const location =
			transformLocation === undefined ? match.location : String(await transformLocation(match.location, url, match));
		const headers = new Headers({ location });
		if (redirectBy !== false) {
			headers.set('x-redirect-by', redirectBy);
		}
		return new Response(null, { status: match.status, headers });
	};
}
