/**
 * Work that may outlive the response, such as checking the store for a new version. Astro gives an
 * adapter's `waitUntil` to cache providers only, so it is looked for where each adapter puts it
 * (A4, "Astro 7 at runtime"), without importing anything from a platform.
 */

/** Runs a promise past the response where the platform allows it. */
export type Background = (work: Promise<unknown>) => void;

type WaitUntil = (work: Promise<unknown>) => void;

function property(value: unknown, name: string): unknown {
	return typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[name] : undefined;
}

/** The owner's `waitUntil`, called as a method: Cloudflare's refuses to run without its `this`. */
function waitUntilOn(owner: unknown): WaitUntil | undefined {
	const waitUntil = property(owner, 'waitUntil');
	if (typeof waitUntil !== 'function') {
		return undefined;
	}
	return (work) => {
		(waitUntil as (this: unknown, work: Promise<unknown>) => void).call(owner, work);
	};
}

/** Vercel's request context, which `@vercel/functions` reads, for its functions. */
const VERCEL_REQUEST_CONTEXT = Symbol.for('@vercel/request-context');

function vercelContext(): unknown {
	const holder = (globalThis as Record<symbol, unknown>)[VERCEL_REQUEST_CONTEXT];
	const get = property(holder, 'get');
	return typeof get === 'function' ? (get as (this: unknown) => unknown).call(holder) : undefined;
}

/**
 * The request's `waitUntil`, looked for in this order:
 *
 * 1. `locals.cfContext`: Cloudflare.
 * 2. `locals.netlify.context`: Netlify's functions and edge middleware.
 * 3. `locals.vercel.edge`: Vercel's edge middleware.
 * 4. Vercel's request context on `globalThis`: Vercel's functions.
 *
 * Node has none and needs none: the process outlives the response, so the promise just runs.
 */
function waitUntilFor(locals: unknown): WaitUntil | undefined {
	try {
		return (
			waitUntilOn(property(locals, 'cfContext')) ??
			waitUntilOn(property(property(locals, 'netlify'), 'context')) ??
			waitUntilOn(property(property(locals, 'vercel'), 'edge')) ??
			waitUntilOn(vercelContext())
		);
	} catch {
		// A getter that throws, as Cloudflare's removed `locals.runtime` does, means no waitUntil here.
		return undefined;
	}
}

/**
 * How to run background work for a request, from its `locals`. The work's own errors are caught,
 * so a failure can never surface as an unhandled rejection.
 */
export function backgroundFor(locals: unknown): Background {
	const waitUntil = waitUntilFor(locals);
	return (work) => {
		const settled = work.then(
			() => undefined,
			() => undefined,
		);
		waitUntil?.(settled);
	};
}
