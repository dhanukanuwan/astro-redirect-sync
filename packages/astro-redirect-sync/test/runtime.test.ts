import { SIGNATURE_HEADER, TIMESTAMP_HEADER, memory, verify, type Storage } from '@wpdoctor/astro-redirect-sync-core';
import type { APIContext } from 'astro';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import notify from '../../../contract/notify.json' with { type: 'json' };
import example from '../../../contract/payload.json' with { type: 'json' };
import { hasRule } from '../src/matcher/index.js';
import { createRuntime, type RuntimeOptions } from '../src/runtime/runtime.js';
import type { RuntimeSettings } from '../src/runtime/settings.js';
import { VERSION_KEY, rulesKey } from '../src/runtime/store.js';
import { rulesVersion, type RulesPayload } from '../src/wordpress.js';

const SECRET = notify.secret;
const NOW = notify.now * 1000;
const payload = example.payload as RulesPayload;

function found<T>(value: T | undefined, what: string): T {
	if (value === undefined) {
		throw new Error(`The contract has no ${what}`);
	}
	return value;
}

/** The contract's notify to a frontend at the root of its host. */
const sent = found(
	notify.requests.find((request) => request.frontend === 'https://www.example.com'),
	'notify for https://www.example.com',
);
/** The contract's rule for /old-page. */
const oldPage = found(
	payload.rules.find((rule) => rule.id === 1),
	'rule 1',
);

function notifyRequest(): Request {
	return new Request(sent.url, { method: 'POST', headers: sent.headers, body: sent.body });
}

const SETTINGS: RuntimeSettings = {
	wordpressUrl: 'https://cms.example.com',
	exclude: [{ path: '/_astro' }, { path: '/_wpdoctor/redirect-sync' }],
	forwardQueryOnMiss: false,
	redirectBy: 'redirection',
	checkInterval: 30,
	trailingSlash: 'ignore',
};

/**
 * A WordPress that answers the rules endpoint with `current`, takes every report, and records each
 * request.
 */
function fakeWordPress() {
	const state = {
		current: payload,
		requests: [] as { url: string; method: string; headers: Headers; body: string | undefined }[],
		reports: [] as unknown[],
		down: false,
	};
	const fetch = vi.fn((input: string | URL | Request, init?: RequestInit) => {
		const headers = new Headers(init?.headers);
		const method = init?.method ?? 'GET';
		const body = typeof init?.body === 'string' ? init.body : undefined;
		state.requests.push({ url: input instanceof Request ? input.url : input.toString(), method, headers, body });
		if (state.down) {
			return Promise.resolve(new Response('{}', { status: 500 }));
		}
		if (method === 'POST') {
			state.reports.push(JSON.parse(body ?? 'null'));
			return Promise.resolve(
				new Response('{"recorded":true}', { status: 200, headers: { 'content-type': 'application/json' } }),
			);
		}
		if (headers.get('if-none-match') === `"${state.current.version}"`) {
			return Promise.resolve(new Response(null, { status: 304 }));
		}
		return Promise.resolve(
			new Response(JSON.stringify(state.current), {
				status: 200,
				headers: { 'content-type': 'application/json', etag: `"${state.current.version}"` },
			}),
		);
	});
	return { state, fetch };
}

let time: number;
let warnings: string[];

/** Background work the runtime hands to the platform's waitUntil, through `locals`. */
let pending: Promise<unknown>[];
const locals = {
	cfContext: {
		waitUntil: (work: Promise<unknown>) => {
			pending.push(work);
		},
	},
};

beforeEach(() => {
	time = NOW;
	warnings = [];
	pending = [];
});

function setup(overrides: Omit<Partial<RuntimeOptions>, 'settings'> & { settings?: Partial<RuntimeSettings> } = {}) {
	const wordpress = fakeWordPress();
	const inner = memory();
	const made = { count: 0 };
	const { settings, ...rest } = overrides;
	const runtime = createRuntime({
		settings: { ...SETTINGS, ...settings },
		storage: () => {
			made.count += 1;
			return Promise.resolve(inner);
		},
		secret: () => SECRET,
		fetch: wordpress.fetch,
		warn: (text) => warnings.push(text),
		now: () => time,
		...rest,
	});
	return { runtime, wordpress, inner, made };
}

/**
 * Lets background work finish: what went through `locals`, however long Web Crypto takes, and
 * then a few more turns for work started without them.
 */
async function settle(): Promise<void> {
	while (pending.length > 0) {
		await Promise.all(pending.splice(0));
	}
	for (let turn = 0; turn < 10; turn += 1) {
		await new Promise((resolve) => setImmediate(resolve));
	}
}

describe('the rules', () => {
	test('a cold instance pulls them from WordPress, signed with the secret, and seeds the store', async () => {
		const { runtime, wordpress, inner } = setup();
		expect(await runtime.redirectFor('/old-page', { locals })).toEqual({
			location: '/new-page',
			status: 301,
			ruleId: 1,
		});

		const [request] = wordpress.state.requests;
		expect(request?.url).toBe('https://cms.example.com/wp-json/wpdoctor/v1/redirects');
		const verification = await verify(
			SECRET,
			{
				method: 'GET',
				path: '/wp-json/wpdoctor/v1/redirects',
				timestamp: request?.headers.get(TIMESTAMP_HEADER) ?? null,
				signature: request?.headers.get(SIGNATURE_HEADER) ?? null,
			},
			Math.floor(Date.now() / 1000),
		);
		expect(verification).toBe('valid');

		await settle();
		expect(await inner.get(VERSION_KEY)).toBe(payload.version);
		expect(await inner.get(rulesKey(payload.version))).not.toBeNull();
	});

	test('from the REST root given as restUrl', async () => {
		const { runtime, wordpress } = setup({ settings: { restUrl: 'https://example.com/?rest_route=/' } });
		await runtime.getRedirectIndex({ locals });
		expect(wordpress.state.requests[0]?.url).toBe('https://example.com/?rest_route=/wpdoctor/v1/redirects');
	});

	test.each([
		['not set', undefined],
		['shorter than 32 bytes', 'x'.repeat(31)],
	])('with a secret %s, WordPress isn’t asked, and the warning says why', async (_name, secret) => {
		const { runtime, wordpress } = setup({ secret: () => secret });
		expect(await runtime.redirectFor('/old-page')).toBeNull();
		expect(wordpress.fetch).not.toHaveBeenCalled();
		expect(warnings).toEqual([
			expect.stringContaining(
				"This site has no WPDOCTOR_SECRET of 32 bytes or more, so it can't sign its request for the rules.",
			),
		]);
	});

	test('a changed secret gets a client signed with it', async () => {
		const env = { secret: 'first-secret-that-is-long-enough-0123456' };
		const { runtime, wordpress } = setup({
			secret: () => env.secret,
			settings: { pollInterval: 60 },
		});
		await runtime.getRedirectIndex({ locals });
		env.secret = SECRET;
		time += 61_000;
		await runtime.getRedirectIndex({ locals });
		await settle();

		const signedWith = async (index: number, secret: string) => {
			const request = wordpress.state.requests[index];
			return verify(
				secret,
				{
					method: 'GET',
					path: '/wp-json/wpdoctor/v1/redirects',
					timestamp: request?.headers.get(TIMESTAMP_HEADER) ?? null,
					signature: request?.headers.get(SIGNATURE_HEADER) ?? null,
				},
				Math.floor(Date.now() / 1000),
			);
		};
		expect(wordpress.state.requests).toHaveLength(2);
		expect(await signedWith(0, 'first-secret-that-is-long-enough-0123456')).toBe('valid');
		expect(await signedWith(1, SECRET)).toBe('valid');
	});

	test('checkInterval and pollInterval come from the settings', async () => {
		const { runtime, wordpress, inner } = setup({ settings: { checkInterval: 5, pollInterval: 120 } });
		await runtime.getRedirectIndex({ locals });
		await settle();

		// The store gets a new version: seen after 5 seconds, not before.
		const rules = [{ ...oldPage, target: '/newer' }];
		const newer = { ...payload, rules, generatedAt: '2027-01-01T00:01:00Z', version: await rulesVersion(rules) };
		await inner.set(rulesKey(newer.version), JSON.stringify(newer));
		await inner.set(VERSION_KEY, newer.version);
		time += 4_000;
		await runtime.getRedirectIndex({ locals });
		await settle();
		expect(runtime.store.version).toBe(payload.version);
		time += 1_000;
		await runtime.getRedirectIndex({ locals });
		await settle();
		expect(runtime.store.version).toBe(newer.version);

		// WordPress is asked again after 120 seconds.
		expect(wordpress.state.requests).toHaveLength(1);
		time += 115_000;
		await runtime.getRedirectIndex({ locals });
		await settle();
		expect(wordpress.state.requests).toHaveLength(2);
	});

	test('the store is made once, and again only after an attempt failed', async () => {
		const inner = memory();
		const attempts = { count: 0 };
		const { runtime } = setup({
			storage: () => {
				attempts.count += 1;
				return attempts.count === 1 ? Promise.reject(new Error('not yet')) : Promise.resolve(inner);
			},
		});
		// The cold load can't make it, so the rules come from WordPress.
		expect(await runtime.isRedirected('/old-page', { locals })).toBe(true);
		await settle();
		expect(attempts.count).toBe(1);

		expect((await runtime.sync(notifyRequest(), locals)).status).toBe(202);
		await settle();
		expect((await runtime.sync(notifyRequest(), locals)).status).toBe(202);
		await settle();
		expect(attempts.count).toBe(2);
	});
});

describe('the WordPress address', () => {
	test('without wordpressUrl in the settings: WPDOCTOR_WORDPRESS_URL, read when the rules are pulled', async () => {
		const { runtime, wordpress } = setup({
			settings: { wordpressUrl: undefined },
			wordpressUrl: () => 'https://cms.example.org/',
		});
		expect(await runtime.isRedirected('/old-page', { locals })).toBe(true);
		expect(wordpress.state.requests[0]?.url).toBe('https://cms.example.org/wp-json/wpdoctor/v1/redirects');
	});

	test('the option wins: WPDOCTOR_WORDPRESS_URL isn’t read', async () => {
		const variable = vi.fn(() => 'https://cms.example.org');
		const { runtime, wordpress } = setup({ wordpressUrl: variable });
		await runtime.getRedirectIndex({ locals });
		expect(wordpress.state.requests[0]?.url).toBe('https://cms.example.com/wp-json/wpdoctor/v1/redirects');
		expect(variable).not.toHaveBeenCalled();
	});

	test('a changed WPDOCTOR_WORDPRESS_URL gets a client for the new address', async () => {
		const env = { url: 'https://cms.example.org' };
		const { runtime, wordpress } = setup({
			settings: { wordpressUrl: undefined, pollInterval: 60 },
			wordpressUrl: () => env.url,
		});
		await runtime.getRedirectIndex({ locals });
		env.url = 'https://staging.example.org';
		time += 61_000;
		await runtime.getRedirectIndex({ locals });
		await settle();
		expect(wordpress.state.requests.map((request) => request.url)).toEqual([
			'https://cms.example.org/wp-json/wpdoctor/v1/redirects',
			'https://staging.example.org/wp-json/wpdoctor/v1/redirects',
		]);
	});

	test.each([
		['not set', undefined],
		['empty', ''],
	])(
		'neither the option nor WPDOCTOR_WORDPRESS_URL (%s): 502 at once, as the contract answers, and the warning says what to set',
		async (_name, url) => {
			const { runtime, wordpress } = setup({ settings: { wordpressUrl: undefined }, wordpressUrl: () => url });
			const answer = await runtime.sync(notifyRequest(), locals);
			const expected = found(
				notify.answers.find((entry) => entry.name === 'wordpress'),
				'answer named wordpress',
			);
			expect(answer.status).toBe(expected.status);
			expect(await answer.json()).toEqual(expected.body);
			expect(pending).toEqual([]);
			expect(await runtime.redirectFor('/old-page')).toBeNull();
			expect(warnings).toEqual([expect.stringContaining('set the server environment variable WPDOCTOR_WORDPRESS_URL')]);
			expect(wordpress.fetch).not.toHaveBeenCalled();
		},
	);

	test.each([
		['not a URL', 'cms.example.org'],
		['not http', 'ftp://cms.example.org'],
		['with a password', 'https://admin:hunter2@cms.example.org'],
	])('a WPDOCTOR_WORDPRESS_URL that is %s: refused, without repeating it', async (_name, url) => {
		const { runtime, wordpress } = setup({ settings: { wordpressUrl: undefined }, wordpressUrl: () => url });
		const answer = await runtime.sync(notifyRequest(), locals);
		expect(answer.status).toBe(502);
		const { message } = (await answer.json()) as { message: string };
		expect(message).toBe(
			"This site's WPDOCTOR_WORDPRESS_URL isn't the address of a WordPress site: it starts with https:// or http://, without a user name or password.",
		);
		expect(message).not.toContain(url);
		expect(wordpress.fetch).not.toHaveBeenCalled();
	});
});

describe('redirectFor() and isRedirected()', () => {
	test.each([
		['a path', '/old-page', '/new-page'],
		// The pattern captures the query too, as in WordPress; the fragment is never sent.
		['a path with a query and a fragment', '/shop/hat?size=2#top', '/store/hat?size=2'],
		['a full URL', 'https://www.example.com/shop/hat', '/store/hat'],
		['a URL object', new URL('https://www.example.com/old-page'), '/new-page'],
	])('take %s', async (_name, url, location) => {
		const { runtime } = setup();
		expect((await runtime.redirectFor(url))?.location).toBe(location);
		expect(await runtime.isRedirected(url)).toBe(true);
	});

	test('the query is part of the match', async () => {
		const { runtime } = setup();
		expect((await runtime.redirectFor('/search?b=2&a=1'))?.location).toBe('/find');
		expect(await runtime.isRedirected('/search?b=2')).toBe(false);
	});

	test('a URL nothing redirects', async () => {
		const { runtime } = setup();
		expect(await runtime.redirectFor('/page')).toBeNull();
		expect(await runtime.isRedirected('/page')).toBe(false);
	});

	test('a path the integration leaves alone never redirects, and WordPress isn’t asked', async () => {
		const { runtime, wordpress } = setup({ settings: { exclude: [{ path: '/old-page' }] } });
		expect(await runtime.redirectFor('/old-page?x=1')).toBeNull();
		expect(await runtime.isRedirected('https://www.example.com/old-page/more')).toBe(false);
		expect(wordpress.fetch).not.toHaveBeenCalled();
	});

	test('forwardQueryOnMiss: the settings’, unless the lookup says otherwise', async () => {
		const off = setup();
		expect(await off.runtime.isRedirected('/old-page?utm_source=x')).toBe(false);
		expect((await off.runtime.redirectFor('/old-page?utm_source=x', { forwardQueryOnMiss: true }))?.location).toBe(
			'/new-page?utm_source=x',
		);
		const on = setup({ settings: { forwardQueryOnMiss: true } });
		expect(await on.runtime.isRedirected('/old-page?utm_source=x')).toBe(true);
		expect(await on.runtime.isRedirected('/old-page?utm_source=x', { forwardQueryOnMiss: false })).toBe(false);
	});

	test('while WordPress gives no rules, nothing redirects', async () => {
		const { runtime, wordpress } = setup();
		wordpress.state.down = true;
		expect(await runtime.redirectFor('/old-page')).toBeNull();
	});

	test.each(['old-page', '//www.example.com/old-page', ''])('refuse %j: neither a path nor a URL', async (url) => {
		const { runtime } = setup();
		await expect(runtime.redirectFor(url)).rejects.toThrow(
			`Give a path that starts with "/", or a full URL: ${JSON.stringify(url)}`,
		);
	});

	test('background work uses the locals’ waitUntil', async () => {
		const { runtime } = setup();
		const waitUntil = vi.fn();
		await runtime.redirectFor('/old-page', { locals: { cfContext: { waitUntil } } });
		// The cold load seeds the store in the background.
		expect(waitUntil).toHaveBeenCalledTimes(1);
	});
});

describe('getRedirectIndex()', () => {
	test('gives the rules, for checking many URLs with hasRule()', async () => {
		const { runtime } = setup();
		const index = await runtime.getRedirectIndex();
		expect(index?.size).toBe(payload.rules.length);
		expect(index !== null && hasRule(index, '/old-page')).toBe(true);
		expect(index !== null && hasRule(index, '/page')).toBe(false);
	});

	test('null while there are none', async () => {
		const { runtime } = setup({ secret: () => undefined });
		expect(await runtime.getRedirectIndex()).toBeNull();
	});
});

describe('the sync route and the middleware share the rules', () => {
	test('a notify’s rules are what the middleware answers with next', async () => {
		const { runtime, wordpress } = setup();
		const middleware = runtime.redirectMiddleware();
		const call = async (url: string) => {
			const context = { request: new Request(url), isPrerendered: false, locals: {} } as unknown as APIContext;
			return (await middleware(context, () => Promise.resolve(new Response('the page')))) as Response;
		};
		expect((await call('https://www.example.com/old-page')).headers.get('location')).toBe('/new-page');

		const rules = [{ ...oldPage, target: '/newest' }];
		wordpress.state.current = {
			...payload,
			rules,
			generatedAt: '2027-01-01T00:02:00Z',
			version: await rulesVersion(rules),
		};
		const answer = await runtime.sync(notifyRequest(), locals);
		expect(answer.status).toBe(202);
		expect(pending).toHaveLength(1);
		await settle();
		expect((await call('https://www.example.com/old-page')).headers.get('location')).toBe('/newest');
		expect(wordpress.state.reports).toEqual([expect.objectContaining({ id: notify.id, changed: true, count: 1 })]);
	});

	test('the report goes to WordPress, signed, with the notify’s ID and the result', async () => {
		const { runtime, wordpress } = setup();
		expect((await runtime.sync(notifyRequest(), locals)).status).toBe(202);
		await settle();
		const posted = wordpress.state.requests.filter((request) => request.method === 'POST');
		expect(posted).toHaveLength(1);
		const [report] = posted;
		expect(report?.url).toBe('https://cms.example.com/wp-json/wpdoctor/v1/redirects/report');
		expect(JSON.parse(report?.body ?? 'null')).toEqual({
			id: notify.id,
			version: payload.version,
			count: payload.rules.length,
			changed: true,
			uncompilable: [13],
			trailingSlash: { setting: 'ignore', unreachable: [] },
		});
		const verification = await verify(
			SECRET,
			{
				method: 'POST',
				path: '/wp-json/wpdoctor/v1/redirects/report',
				body: report?.body ?? '',
				timestamp: report?.headers.get(TIMESTAMP_HEADER) ?? null,
				signature: report?.headers.get(SIGNATURE_HEADER) ?? null,
			},
			// Signed by the clock, not the test's time.
			Number(report?.headers.get(TIMESTAMP_HEADER)),
		);
		expect(verification).toBe('valid');
	});

	test('the middleware uses the settings’ exclusions and X-Redirect-By', async () => {
		const { runtime } = setup({ settings: { redirectBy: false, exclude: [{ path: '/shop' }] } });
		const middleware = runtime.redirectMiddleware();
		const call = async (url: string) => {
			const context = { request: new Request(url), isPrerendered: false, locals: {} } as unknown as APIContext;
			return (await middleware(context, () => Promise.resolve(new Response('the page')))) as Response;
		};
		const redirected = await call('https://www.example.com/old-page');
		expect(redirected.status).toBe(301);
		expect(redirected.headers.has('x-redirect-by')).toBe(false);
		expect(await (await call('https://www.example.com/shop/hat')).text()).toBe('the page');
	});

	test('the middleware’s options are checked when it is made', () => {
		const { runtime } = setup();
		expect(() => runtime.redirectMiddleware({ redirectBy: '' })).toThrow(TypeError);
	});
});

test('a store that fails to be made is only a warning for the middleware', async () => {
	const failing = (): Promise<Storage> => Promise.reject(new Error('REDIS_URL is not set'));
	const { runtime } = setup({ storage: failing });
	expect((await runtime.redirectFor('/old-page'))?.location).toBe('/new-page');
	expect(warnings).toEqual([expect.stringContaining('REDIS_URL is not set')]);
});
