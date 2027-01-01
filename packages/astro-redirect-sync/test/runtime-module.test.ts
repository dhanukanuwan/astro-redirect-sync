// The public runtime module, as a site imports it. Its settings and secret come from the
// integration's virtual module and astro:env/server, both stubbed here (vitest.config.ts).
import type { APIContext } from 'astro';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import notify from '../../../contract/notify.json' with { type: 'json' };
import example from '../../../contract/payload.json' with { type: 'json' };
import {
	getRedirectIndex,
	hasRule,
	isRedirected,
	matchRule,
	redirectFor,
	redirectMiddleware,
} from '../src/runtime/index.js';
import { runtime } from '../src/runtime/instance.js';
import { VERSION_KEY, rulesKey } from '../src/runtime/store.js';
import { variables } from './stubs/astro-env-server.js';
import { made, settings, stubStorage } from './stubs/runtime-config.js';

const fetch = vi.fn<() => Promise<Response>>(() =>
	Promise.reject(new Error('WordPress is not asked while the store has the rules')),
);

beforeAll(async () => {
	vi.stubGlobal('fetch', fetch);
	await stubStorage.set(rulesKey(example.payload.version), JSON.stringify(example.payload));
	await stubStorage.set(VERSION_KEY, example.payload.version);
});

afterAll(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

test('the lookups read the rules from the store the descriptor names', async () => {
	expect(await redirectFor('/old-page')).toEqual({ location: '/new-page', status: 301, ruleId: 1 });
	expect(await isRedirected('/page')).toBe(false);
	const index = await getRedirectIndex();
	expect(index !== null && hasRule(index, '/old-page')).toBe(true);
	expect(index === null ? null : matchRule(index, '/shop/hat')?.location).toBe('/store/hat');
	expect(fetch).not.toHaveBeenCalled();
});

test('the storage module gets its config, and env reads server variables with getSecret()', () => {
	expect(made.config).toEqual({ name: 'stub' });
	variables.REDIS_URL = 'redis://example.com:6379';
	expect(made.context?.env('REDIS_URL')).toBe('redis://example.com:6379');
	expect(made.context?.env('UNSET')).toBeUndefined();
});

test('the integration’s settings apply: its exclusions and X-Redirect-By', async () => {
	expect(await isRedirected('/_astro/old-page')).toBe(false);
	const middleware = redirectMiddleware();
	const context = { request: new Request('https://www.example.com/old-page'), isPrerendered: false, locals: {} };
	const response = (await middleware(context as unknown as APIContext, () =>
		Promise.resolve(new Response()),
	)) as Response;
	expect(response.status).toBe(301);
	expect(response.headers.get('x-redirect-by')).toBe('redirection');
});

test('the sync route checks the signature with WPDOCTOR_SECRET from getSecret()', async () => {
	vi.useFakeTimers({ now: notify.now * 1000, toFake: ['Date'] });
	const sent = notify.requests.find((candidate) => candidate.frontend === 'https://www.example.com');
	if (sent === undefined) {
		throw new Error('notify.json has no request for https://www.example.com');
	}
	const request = () => new Request(sent.url, { method: 'POST', headers: sent.headers, body: sent.body });
	expect((await runtime.sync(request(), {})).status).toBe(503);

	variables.WPDOCTOR_SECRET = notify.secret;
	const reports: unknown[] = [];
	fetch.mockImplementation((...args: unknown[]) => {
		const init = args[1] as RequestInit | undefined;
		if (init?.method === 'POST') {
			reports.push(JSON.parse(typeof init.body === 'string' ? init.body : 'null'));
			return Promise.resolve(new Response('{"recorded":true}', { headers: { 'content-type': 'application/json' } }));
		}
		return Promise.resolve(
			new Response(JSON.stringify(example.payload), { headers: { 'content-type': 'application/json' } }),
		);
	});
	const answer = await runtime.sync(request(), {});
	expect(answer.status).toBe(202);
	expect(await answer.json()).toEqual(notify.answers.find((candidate) => candidate.name === 'accepted')?.body);
	const unchanged = notify.report.requests.find((candidate) => candidate.name === 'unchanged');
	await vi.waitFor(() => {
		expect(reports).toEqual([JSON.parse(unchanged?.body ?? 'null')]);
	});
});

test('without wordpressUrl in the settings, WPDOCTOR_WORDPRESS_URL from getSecret() is the address', async () => {
	const sent = notify.requests.find((candidate) => candidate.frontend === 'https://www.example.com');
	if (sent === undefined) {
		throw new Error('notify.json has no request for https://www.example.com');
	}
	const given = settings.wordpressUrl;
	settings.wordpressUrl = undefined;
	variables.WPDOCTOR_WORDPRESS_URL = 'https://cms.example.org';
	const asked: string[] = [];
	fetch.mockImplementation((...args: unknown[]) => {
		asked.push(String(args[0]));
		return Promise.resolve(
			new Response(JSON.stringify(example.payload), { headers: { 'content-type': 'application/json' } }),
		);
	});
	try {
		const answer = await runtime.sync(
			new Request(sent.url, { method: 'POST', headers: sent.headers, body: sent.body }),
			{},
		);
		expect(answer.status).toBe(202);
		await vi.waitFor(() => {
			expect(asked).toEqual([
				'https://cms.example.org/wp-json/wpdoctor/v1/redirects',
				'https://cms.example.org/wp-json/wpdoctor/v1/redirects/report',
			]);
		});
	} finally {
		settings.wordpressUrl = given;
		delete variables.WPDOCTOR_WORDPRESS_URL;
	}
});

test('the files Astro imports: the sync route takes every method, the middleware redirects', async () => {
	const route = await import('../src/integration/sync-route.js');
	expect(route.prerender).toBe(false);
	const context = { request: new Request('https://www.example.com/_wpdoctor/redirect-sync'), locals: {} };
	const answer = await route.ALL(context as unknown as APIContext);
	expect(answer.status).toBe(405);

	const { onRequest } = await import('../src/integration/middleware.js');
	const page = { request: new Request('https://www.example.com/old-page'), isPrerendered: false, locals: {} };
	const response = (await onRequest(page as unknown as APIContext, () => Promise.resolve(new Response()))) as Response;
	expect(response.headers.get('location')).toBe('/new-page');
});
