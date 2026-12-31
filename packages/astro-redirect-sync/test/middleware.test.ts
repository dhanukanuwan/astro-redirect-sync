import type { APIContext } from 'astro';
import { describe, expect, test, vi } from 'vitest';
import { compileRules, type RedirectRule, type RuleIndex } from '../src/matcher/index.js';
import {
	DEFAULT_REDIRECT_BY,
	createRedirectMiddleware,
	type MiddlewareDefaults,
	type RedirectMiddlewareOptions,
} from '../src/runtime/middleware.js';
import { exclusionTest, toExclusion } from '../src/runtime/settings.js';

function rule(id: number, source: string, target: string, fields: Partial<RedirectRule> = {}): RedirectRule {
	return {
		id,
		source,
		key: source.toLowerCase(),
		target,
		status: 301,
		regex: false,
		ignoreCase: false,
		ignoreTrailing: false,
		query: 'exact',
		...fields,
	};
}

const RULES = [
	rule(1, '/old', '/new'),
	rule(2, '/gone', '/elsewhere', { status: 308 }),
	rule(3, '/cleaned', '"<>"'),
	rule(4, '/api/old', '/api/new'),
	rule(5, '/apis', '/apis-new'),
	rule(6, '/query?a=1', '/with-a'),
	rule(7, '/found', 'https://www.example.com/found', { status: 302 }),
];

const DEFAULTS: MiddlewareDefaults = {
	excluded: exclusionTest([{ path: '/_astro' }]),
	forwardQueryOnMiss: false,
	redirectBy: DEFAULT_REDIRECT_BY,
};

interface Run {
	response: Response;
	nextCalls: number;
	indexCalls: unknown[];
}

function setup(
	options: RedirectMiddlewareOptions = {},
	{
		rules = compileRules(RULES),
		defaults = DEFAULTS,
	}: { rules?: RuleIndex | null; defaults?: MiddlewareDefaults } = {},
) {
	const indexCalls: unknown[] = [];
	const middleware = createRedirectMiddleware(
		(locals) => {
			indexCalls.push(locals);
			return Promise.resolve(rules);
		},
		defaults,
		options,
	);
	return async (
		url: string,
		{
			method = 'GET',
			isPrerendered = false,
			locals = {},
		}: { method?: string; isPrerendered?: boolean; locals?: object } = {},
	): Promise<Run> => {
		const context = { request: new Request(url, { method }), isPrerendered, locals } as unknown as APIContext;
		let nextCalls = 0;
		const response = await middleware(context, () => {
			nextCalls += 1;
			return Promise.resolve(new Response('the page'));
		});
		if (!(response instanceof Response)) {
			throw new Error('the middleware gave no response');
		}
		return { response, nextCalls, indexCalls };
	};
}

describe('a request a rule matches', () => {
	test('is answered with the rule’s status and location, and the site isn’t asked', async () => {
		const { response, nextCalls } = await setup()('https://www.example.com/old');
		expect(response.status).toBe(301);
		expect(response.headers.get('location')).toBe('/new');
		expect(response.headers.get('x-redirect-by')).toBe('redirection');
		expect(await response.text()).toBe('');
		expect(nextCalls).toBe(0);
	});

	test.each([
		['/gone', 308, '/elsewhere'],
		['/found', 302, 'https://www.example.com/found'],
	])('%s: %i to %s', async (path, status, location) => {
		const { response } = await setup()(`https://www.example.com${path}`);
		expect(response.status).toBe(status);
		expect(response.headers.get('location')).toBe(location);
	});

	test('the query is matched as requested', async () => {
		const run = setup();
		expect((await run('https://www.example.com/query?a=1')).response.headers.get('location')).toBe('/with-a');
		expect((await run('https://www.example.com/query?a=2')).nextCalls).toBe(1);
	});

	test.each(['HEAD', 'POST', 'DELETE'])('%s requests redirect too, as in WordPress', async (method) => {
		const { response } = await setup()('https://www.example.com/old', { method });
		expect(response.status).toBe(301);
	});

	test('a location that cleans to nothing is sent as WordPress sends it: the status, an empty Location', async () => {
		const { response, nextCalls } = await setup()('https://www.example.com/cleaned');
		expect(response.status).toBe(301);
		expect(response.headers.has('location')).toBe(true);
		expect(response.headers.get('location')).toBe('');
		expect(nextCalls).toBe(0);
	});

	test('the request’s locals reach the rules, for background work', async () => {
		const locals = { cfContext: {} };
		const { indexCalls } = await setup()('https://www.example.com/old', { locals });
		expect(indexCalls).toEqual([locals]);
	});
});

describe('a request nothing redirects', () => {
	test('goes on to the site', async () => {
		const { response, nextCalls } = await setup()('https://www.example.com/page');
		expect(await response.text()).toBe('the page');
		expect(nextCalls).toBe(1);
	});

	test('while there are no rules, every request goes on to the site', async () => {
		const { response, nextCalls } = await setup({}, { rules: null })('https://www.example.com/old');
		expect(await response.text()).toBe('the page');
		expect(nextCalls).toBe(1);
	});
});

describe('requests left alone', () => {
	test('the integration’s paths: the rules aren’t even read', async () => {
		const run = setup({}, { rules: compileRules([rule(1, '/_astro/app.js', '/x')]) });
		const { nextCalls, indexCalls } = await run('https://www.example.com/_astro/app.js');
		expect(nextCalls).toBe(1);
		expect(indexCalls).toEqual([]);
	});

	test('prerendered pages: their middleware runs at build time, without the store', async () => {
		const { nextCalls, indexCalls } = await setup()('https://www.example.com/old', { isPrerendered: true });
		expect(nextCalls).toBe(1);
		expect(indexCalls).toEqual([]);
	});

	test('exclude adds a path: it and the paths below it, not a path that only starts the same', async () => {
		const run = setup({ exclude: ['/api'] });
		expect((await run('https://www.example.com/api/old')).nextCalls).toBe(1);
		expect((await run('https://www.example.com/apis')).response.status).toBe(301);
		expect((await run('https://www.example.com/old')).response.status).toBe(301);
		expect((await run('https://www.example.com/_astro/x')).nextCalls).toBe(1);
	});

	test('exclude takes regular expressions, tested against the path', async () => {
		const run = setup({ exclude: [/^\/(?:old|gone)$/g] });
		// A g flag would make the second test start where the first stopped.
		expect((await run('https://www.example.com/old')).nextCalls).toBe(1);
		expect((await run('https://www.example.com/old')).nextCalls).toBe(1);
		expect((await run('https://www.example.com/gone')).nextCalls).toBe(1);
		expect((await run('https://www.example.com/found')).response.status).toBe(302);
	});
});

describe('transformLocation', () => {
	test('is given the location, the request’s URL and the match, and its answer is sent', async () => {
		const transformLocation = vi.fn(
			(location: string, url: URL) => `https://www.example.com${location}?from=${url.pathname}`,
		);
		const { response } = await setup({ transformLocation })('https://www.example.com/old');
		expect(response.headers.get('location')).toBe('https://www.example.com/new?from=/old');
		expect(transformLocation).toHaveBeenCalledWith('/new', new URL('https://www.example.com/old'), {
			location: '/new',
			status: 301,
			ruleId: 1,
		});
	});

	test('may answer later, and with a URL', async () => {
		const transformLocation = (location: string) => Promise.resolve(new URL(location, 'https://www.example.com'));
		const { response } = await setup({ transformLocation })('https://www.example.com/old');
		expect(response.headers.get('location')).toBe('https://www.example.com/new');
	});

	test('runs on an empty location too, so a site can replace it', async () => {
		const transformLocation = (location: string) => (location === '' ? '/' : location);
		const { response } = await setup({ transformLocation })('https://www.example.com/cleaned');
		expect(response.status).toBe(301);
		expect(response.headers.get('location')).toBe('/');
	});

	test('isn’t called when nothing matches', async () => {
		const transformLocation = vi.fn((location: string) => location);
		await setup({ transformLocation })('https://www.example.com/page');
		expect(transformLocation).not.toHaveBeenCalled();
	});
});

describe('X-Redirect-By', () => {
	test('false sends none', async () => {
		const { response } = await setup({ redirectBy: false })('https://www.example.com/old');
		expect(response.headers.has('x-redirect-by')).toBe(false);
	});

	test('a value of its own', async () => {
		const { response } = await setup({ redirectBy: 'my site' })('https://www.example.com/old');
		expect(response.headers.get('x-redirect-by')).toBe('my site');
	});

	test('the integration’s, unless the middleware’s options say otherwise', async () => {
		const defaults = { ...DEFAULTS, redirectBy: false as const };
		expect((await setup({}, { defaults })('https://www.example.com/old')).response.headers.has('x-redirect-by')).toBe(
			false,
		);
		expect(
			(await setup({ redirectBy: 'x' }, { defaults })('https://www.example.com/old')).response.headers.get(
				'x-redirect-by',
			),
		).toBe('x');
	});
});

describe('forwardQueryOnMiss', () => {
	test('off: a request with extra parameters doesn’t match, as in WordPress', async () => {
		expect((await setup()('https://www.example.com/old?utm_source=x')).nextCalls).toBe(1);
	});

	test('on: it matches, and the parameters go to the target', async () => {
		const { response } = await setup({ forwardQueryOnMiss: true })('https://www.example.com/old?utm_source=x');
		expect(response.headers.get('location')).toBe('/new?utm_source=x');
	});

	test('the integration’s, unless the middleware’s options say otherwise', async () => {
		const defaults = { ...DEFAULTS, forwardQueryOnMiss: true };
		expect((await setup({}, { defaults })('https://www.example.com/old?u=1')).response.status).toBe(301);
		expect(
			(await setup({ forwardQueryOnMiss: false }, { defaults })('https://www.example.com/old?u=1')).nextCalls,
		).toBe(1);
	});
});

describe('options a site got wrong are refused when the middleware is made', () => {
	test.each([
		['exclude that isn’t a list', { exclude: '/api' }, /exclude as a list of paths/],
		['an exclude path without its leading /', { exclude: ['api'] }, /exclude as a list of paths/],
		['transformLocation that isn’t a function', { transformLocation: '/x' }, /transformLocation as a function/],
		['an empty redirectBy', { redirectBy: '' }, /redirectBy as a header value/],
		['a redirectBy with a line break', { redirectBy: 'a\r\nSet-Cookie: x' }, /redirectBy as a header value/],
		['a redirectBy outside ASCII', { redirectBy: 'Ändern' }, /redirectBy as a header value/],
		['redirectBy true', { redirectBy: true }, /redirectBy as a header value/],
		[
			'forwardQueryOnMiss that isn’t true or false',
			{ forwardQueryOnMiss: 'yes' },
			/forwardQueryOnMiss as true or false/,
		],
	])('%s', (_name, options, message) => {
		expect(() => setup(options as RedirectMiddlewareOptions)).toThrow(message);
		expect(() => setup(options as RedirectMiddlewareOptions)).toThrow(TypeError);
	});
});

describe('exclusions', () => {
	test.each([
		['/api', '/api', true],
		['/api', '/api/', true],
		['/api', '/api/x/y', true],
		['/api', '/apis', false],
		['/api', '/', false],
		['/api/', '/api/x', true],
		['/api/', '/api/', true],
		['/api/', '/api', false],
	])('the path %s, for %s: %s', (path, pathname, excluded) => {
		expect(exclusionTest([toExclusion(path)])(pathname)).toBe(excluded);
	});

	test('a pattern is kept as its source and flags, without g and y', () => {
		expect(toExclusion(/^\/A/giy)).toEqual({ pattern: '^\\/A', flags: 'i' });
		expect(exclusionTest([toExclusion(/^\/a/i)])('/About')).toBe(true);
	});

	test('nothing to exclude excludes nothing', () => {
		expect(exclusionTest([])('/')).toBe(false);
	});
});
