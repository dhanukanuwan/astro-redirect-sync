/**
 * Everything one server instance needs, made from the integration's settings: the rules in memory,
 * the sync route's handler, the middleware, and the lookups the public runtime module offers.
 */
import type { MiddlewareHandler } from 'astro';
import {
	MIN_SECRET_LENGTH,
	isUsableSecret,
	wordpressClient,
	type Storage,
	type WordPressClient,
} from '@wpdoctor/astro-wp-core';
import { matchRule, type RuleIndex, type RuleMatch } from '../matcher/index.js';
import { fetchRules } from '../wordpress.js';
import { backgroundFor } from './background.js';
import { createRedirectMiddleware, type RedirectMiddlewareOptions } from './middleware.js';
import { exclusionTest, type RuntimeSettings } from './settings.js';
import { createRedirectStore, type RedirectStore } from './store.js';
import { SECRET_VARIABLE, createSyncHandler } from './sync.js';

export interface RuntimeOptions {
	settings: RuntimeSettings;
	/** Makes the store. */
	storage: () => Promise<Storage>;
	/** The shared secret, read at runtime. */
	secret: () => string | undefined;
	/** The `fetch` to reach WordPress with. Default: the global one. */
	fetch?: typeof globalThis.fetch | undefined;
	/** Told what went wrong when the rules in use are kept. Default: `console.warn`. */
	warn?: ((message: string) => void) | undefined;
	/** The time in milliseconds. For tests. */
	now?: (() => number) | undefined;
}

export interface LookupOptions {
	/** The request's `locals`, so background work can use the platform's `waitUntil`. */
	locals?: unknown;
	/** Retries a URL without its extra query parameters. Default: the integration's. */
	forwardQueryOnMiss?: boolean | undefined;
}

export interface Runtime {
	readonly store: RedirectStore;
	/** Answers a request to the sync route. */
	sync: (request: Request, locals: unknown) => Promise<Response>;
	redirectMiddleware: (options?: RedirectMiddlewareOptions) => MiddlewareHandler;
	redirectFor: (url: string | URL, options?: LookupOptions) => Promise<RuleMatch | null>;
	isRedirected: (url: string | URL, options?: LookupOptions) => Promise<boolean>;
	getRedirectIndex: (options?: Pick<LookupOptions, 'locals'>) => Promise<RuleIndex | null>;
}

/** The path, and the path with its query, of a URL given as a path or in full. */
function requested(url: string | URL): { pathname: string; target: string } {
	if (typeof url === 'string' && url.startsWith('/') && !url.startsWith('//')) {
		const hash = url.indexOf('#');
		const target = hash < 0 ? url : url.slice(0, hash);
		const query = target.indexOf('?');
		return { pathname: query < 0 ? target : target.slice(0, query), target };
	}
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		throw new TypeError(`Give a path that starts with "/", or a full URL: ${JSON.stringify(String(url))}`);
	}
	return { pathname: parsed.pathname, target: parsed.pathname + parsed.search };
}

export function createRuntime(options: RuntimeOptions): Runtime {
	const { settings } = options;
	const excluded = exclusionTest(settings.exclude);

	/** The store, made once; made again only after an attempt failed. */
	let made: Promise<Storage> | undefined;
	const storage = (): Promise<Storage> =>
		(made ??= options.storage().catch((error: unknown) => {
			made = undefined;
			throw error;
		}));

	/** A client signed with the secret as it is now. */
	let client: { secret: string; wordpress: WordPressClient } | undefined;
	function wordpress(): WordPressClient {
		const secret = options.secret() ?? '';
		if (!isUsableSecret(secret)) {
			throw new Error(
				`This site has no ${SECRET_VARIABLE} of ${String(MIN_SECRET_LENGTH)} bytes or more, so it can't sign its request for the rules.`,
			);
		}
		if (client?.secret !== secret) {
			client = {
				secret,
				wordpress: wordpressClient({
					url: settings.wordpressUrl,
					restUrl: settings.restUrl,
					auth: { secret },
					fetch: options.fetch,
				}),
			};
		}
		return client.wordpress;
	}
	const pull = async (version?: string) => fetchRules(wordpress(), version);

	const store = createRedirectStore({
		storage,
		fetchRules: pull,
		checkInterval: settings.checkInterval,
		pollInterval: settings.pollInterval,
		warn: options.warn,
		now: options.now,
	});
	const sync = createSyncHandler({
		secret: options.secret,
		storage,
		fetchRules: () => pull(),
		store,
		warn: options.warn,
		now: options.now,
	});
	const getRedirectIndex: Runtime['getRedirectIndex'] = (lookup = {}) => store.index(backgroundFor(lookup.locals));
	const redirectFor: Runtime['redirectFor'] = async (url, lookup = {}) => {
		const { pathname, target } = requested(url);
		if (excluded(pathname)) {
			return null;
		}
		const index = await getRedirectIndex(lookup);
		return index === null
			? null
			: matchRule(index, target, { forwardQueryOnMiss: lookup.forwardQueryOnMiss ?? settings.forwardQueryOnMiss });
	};

	return {
		store,
		sync: (request, locals) => sync(request, backgroundFor(locals)),
		redirectMiddleware: (middlewareOptions) =>
			createRedirectMiddleware(
				(locals) => store.index(backgroundFor(locals)),
				{ excluded, forwardQueryOnMiss: settings.forwardQueryOnMiss, redirectBy: settings.redirectBy },
				middlewareOptions,
			),
		redirectFor,
		isRedirected: async (url, lookup) => (await redirectFor(url, lookup)) !== null,
		getRedirectIndex,
	};
}
