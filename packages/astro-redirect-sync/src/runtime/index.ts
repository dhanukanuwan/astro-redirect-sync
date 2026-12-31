/**
 * `@wpdoctor/astro-redirect-sync/runtime`: the redirects, for a site's own code. It works in a
 * site that has the integration, which gives it its settings.
 *
 * - `redirectMiddleware()`, for a site that places the middleware itself, with `middleware: false`
 *   in the integration's options.
 * - `redirectFor()`, `isRedirected()` and `getRedirectIndex()`, for sitemaps and alternate links,
 *   which shouldn't list a URL that redirects.
 */
import { runtime } from './instance.js';

/**
 * The redirect middleware, for a site that places it in its own `sequence()`. Options given here
 * apply on top of the integration's; `exclude` adds to its paths.
 *
 * @throws {TypeError} When an option is invalid.
 */
export const redirectMiddleware = runtime.redirectMiddleware;

/**
 * The redirect for a URL, given as a path with its query (`/old/?a=1`) or in full: its location as
 * WordPress would send it, its status and the rule's ID. Null when nothing redirects it, when the
 * integration leaves its path alone, or while there are no rules.
 */
export const redirectFor = runtime.redirectFor;

/** Whether a URL redirects, as `redirectFor()` finds it. */
export const isRedirected = runtime.isRedirected;

/**
 * The rules in use, or null while there are none: for checking many URLs at once with
 * `hasRule(index, url)`. The integration's `exclude` isn't applied.
 */
export const getRedirectIndex = runtime.getRedirectIndex;

export { hasRule, matchRule, type RuleIndex, type RuleMatch } from '../matcher/index.js';
export type { RedirectMiddlewareOptions, TransformLocation } from './middleware.js';
export type { LookupOptions } from './runtime.js';
export type { ExcludePattern } from './settings.js';
