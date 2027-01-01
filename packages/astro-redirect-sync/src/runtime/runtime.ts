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
} from '@wpdoctor/astro-redirect-sync-core';
import { matchRule, type RuleIndex, type RuleMatch } from '../matcher/index.js';
import { REPORT_ROUTE, fetchRules } from '../wordpress.js';
import { backgroundFor } from './background.js';
import { createRedirectMiddleware, type RedirectMiddlewareOptions } from './middleware.js';
import { WORDPRESS_URL_VARIABLE, exclusionTest, isWordPressUrl, type RuntimeSettings } from './settings.js';
import { createRedirectStore, message, type RedirectStore } from './store.js';
import { SECRET_VARIABLE, createSyncHandler } from './sync.js';

export interface RuntimeOptions {
	settings: RuntimeSettings;
	/** Makes the store. */
	storage: () => Promise<Storage>;
	/** The shared secret, read at runtime. */
	secret: () => string | undefined;
	/** WPDOCTOR_WORDPRESS_URL, read at runtime: the address when the settings have none. */
	wordpressUrl?: (() => string | undefined) | undefined;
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

	/** The WordPress site's address: the option's, else WPDOCTOR_WORDPRESS_URL's as it is now. */
	function wordpressUrl(): string {
		if (settings.wordpressUrl !== undefined) {
			return settings.wordpressUrl;
		}
		const url = options.wordpressUrl?.() ?? '';
		if (url === '') {
			throw new Error(
				`This site has no WordPress address to pull the rules from: set the server environment variable ${WORDPRESS_URL_VARIABLE}, or the integration's wordpressUrl option.`,
			);
		}
		// The value isn't repeated: it may hold credentials, and this goes to logs.
		if (!isWordPressUrl(url)) {
			throw new Error(
				`This site's ${WORDPRESS_URL_VARIABLE} isn't the address of a WordPress site: it starts with https:// or http://, without a user name or password.`,
			);
		}
		return url;
	}

	/** A client for the address and signed with the secret as they are now. */
	let client: { secret: string; url: string; wordpress: WordPressClient } | undefined;
	function wordpress(): WordPressClient {
		const secret = options.secret() ?? '';
		if (!isUsableSecret(secret)) {
			throw new Error(
				`This site has no ${SECRET_VARIABLE} of ${String(MIN_SECRET_LENGTH)} bytes or more, so it can't sign its request for the rules.`,
			);
		}
		const url = wordpressUrl();
		if (client?.secret !== secret || client.url !== url) {
			client = {
				secret,
				url,
				wordpress: wordpressClient({
					url,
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
		report: (report) => wordpress().post(REPORT_ROUTE, report),
		wordpressProblem: () => {
			try {
				wordpress();
				return null;
			} catch (error) {
				return message(error);
			}
		},
		store,
		trailingSlash: settings.trailingSlash,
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
