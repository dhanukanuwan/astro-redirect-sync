// Builds the fixture sites in test/fixtures with the integration as built (dist/, so `pnpm build`
// first), serves them with the Node adapter, and checks what they answer. A fake WordPress gives
// the rules.
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createRequire } from 'node:module';
import { createServer as createNetServer, type AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sign } from '@wpdoctor/astro-redirect-sync-core';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import type { RedirectRule } from '../src/matcher/index.js';
import { rulesVersion, type RulesPayload } from '../src/wordpress.js';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 120_000 });

const ASTRO = join(dirname(createRequire(import.meta.url).resolve('astro/package.json')), 'bin/astro.mjs');
const FIXTURES = fileURLToPath(new URL('fixtures/', import.meta.url));
const SECRET = 'fixture-secret-0123456789abcdef0123456789';

/** A notify's body with a new ID, as the plugin sends it. */
function notifyBody(id = crypto.randomUUID().replaceAll('-', '')): string {
	return JSON.stringify({ event: 'redirects.changed', id });
}

function rule(id: number, source: string, target: string, regex = false): RedirectRule {
	return {
		id,
		source,
		key: regex ? 'regex' : source,
		target,
		status: 301,
		regex,
		ignoreCase: false,
		ignoreTrailing: false,
		query: 'exact',
	};
}

const RULES = [
	rule(1, '/old-page', '/new-page'),
	rule(2, '/amp', '"<>"'),
	rule(3, '^/_astro/(.*)$', '/assets/$1', true),
	rule(4, '^/_wpdoctor/(.*)$', '/elsewhere', true),
	rule(5, '/kept/old-page', '/elsewhere'),
	rule(6, '^/shop/(.*)$', '/store/$1', true),
	rule(7, '/gated', '/elsewhere'),
	rule(8, '^/feed/.*+$', '/rss', true),
];

async function payloadOf(rules: RedirectRule[], generatedAt: string): Promise<RulesPayload> {
	return {
		schema: 1,
		version: await rulesVersion(rules),
		generatedAt,
		rules,
		skipped: { total: 0, byReason: { condition: 0, action: 0, code: 0, 'empty-target': 0 } },
	};
}

/** A WordPress whose rules endpoint answers with `current`, and that keeps every report. */
const wordpress = {
	current: undefined as RulesPayload | undefined,
	url: '',
	server: undefined as Server | undefined,
	reports: [] as { id: string; [field: string]: unknown }[],
};

const servers: ChildProcess[] = [];

beforeAll(async () => {
	wordpress.current = await payloadOf(RULES, '2027-01-01T00:00:00Z');
	const server = createServer((request, response) => {
		if (
			request.method === 'POST' &&
			request.url === '/wp-json/wpdoctor/v1/redirects/report' &&
			request.headers['x-wpdoctor-signature'] !== undefined
		) {
			let body = '';
			request.on('data', (chunk: Buffer) => (body += chunk.toString()));
			request.on('end', () => {
				wordpress.reports.push(JSON.parse(body) as { id: string });
				response.writeHead(200, { 'content-type': 'application/json' });
				response.end('{"recorded":true}');
			});
			return;
		}
		if (request.url === '/wp-json/wpdoctor/v1/redirects' && request.headers['x-wpdoctor-signature'] !== undefined) {
			response.writeHead(200, { 'content-type': 'application/json' });
			response.end(JSON.stringify(wordpress.current));
			return;
		}
		response.writeHead(401, { 'content-type': 'application/json' });
		response.end('{"code":"rest_forbidden","message":"Unsigned","data":{"status":401}}');
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	wordpress.server = server;
	wordpress.url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});

afterAll(async () => {
	for (const child of servers) {
		child.kill();
	}
	await new Promise((resolve) => wordpress.server?.close(resolve));
});

/** The environment for a child: without Vitest's NODE_ENV, which would change how Astro builds. */
function childEnv(env: Record<string, string>): NodeJS.ProcessEnv {
	const inherited = { ...process.env };
	delete inherited.NODE_ENV;
	return { ...inherited, ASTRO_TELEMETRY_DISABLED: '1', FIXTURE_WORDPRESS_URL: wordpress.url, ...env };
}

/** Runs `astro build` on a fixture, and gives its exit code and output. */
function build(fixture: string, env: Record<string, string> = {}): Promise<{ code: number; output: string }> {
	return new Promise((resolve) => {
		execFile(
			process.execPath,
			[ASTRO, 'build', '--root', join(FIXTURES, fixture)],
			{ env: childEnv(env), maxBuffer: 16 * 1024 * 1024 },
			(error, stdout, stderr) => {
				resolve({ code: error === null ? 0 : Number(error.code ?? 1), output: `${stdout}${stderr}` });
			},
		);
	});
}

function freePort(): Promise<number> {
	return new Promise((resolve) => {
		const probe = createNetServer();
		probe.listen(0, '127.0.0.1', () => {
			const { port } = probe.address() as AddressInfo;
			probe.close(() => {
				resolve(port);
			});
		});
	});
}

/** Serves a built fixture with the Node adapter's standalone server, and gives its address. */
async function serve(fixture: string, env: Record<string, string> = {}): Promise<string> {
	const port = await freePort();
	const child = spawn(process.execPath, [join(FIXTURES, fixture, 'dist/server/entry.mjs')], {
		env: childEnv({ HOST: '127.0.0.1', PORT: String(port), ...env }),
		stdio: 'ignore',
	});
	servers.push(child);
	const url = `http://127.0.0.1:${String(port)}`;
	for (let attempt = 0; attempt < 100; attempt += 1) {
		try {
			await fetch(url);
			return url;
		} catch {
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
	}
	throw new Error(`The ${fixture} fixture didn't start`);
}

function get(url: string): Promise<Response> {
	return fetch(url, { redirect: 'manual' });
}

/** A notify, signed for the path of `url` as the plugin signs it. */
async function notify(url: string, secret = SECRET, body = notifyBody()): Promise<Response> {
	const headers = await sign(secret, { method: 'POST', path: new URL(url).pathname, body });
	return fetch(url, {
		method: 'POST',
		redirect: 'manual',
		headers: { 'content-type': 'application/json', ...headers },
		body,
	});
}

/** A notify that is accepted, and the report the site sends WordPress for it. */
async function sync(url: string): Promise<Record<string, unknown>> {
	const id = crypto.randomUUID().replaceAll('-', '');
	const answer = await notify(url, SECRET, notifyBody(id));
	expect(answer.status).toBe(202);
	expect(await answer.json()).toEqual({ id });
	for (let attempt = 0; attempt < 200; attempt += 1) {
		const report = wordpress.reports.find((entry) => entry.id === id);
		if (report !== undefined) {
			return report;
		}
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
	throw new Error(`No report came for the notify to ${url}`);
}

async function expectBuilt(fixture: string, env: Record<string, string> = {}): Promise<string> {
	const { code, output } = await build(fixture, env);
	if (code !== 0) {
		throw new Error(`The ${fixture} fixture didn't build:\n${output}`);
	}
	return output;
}

describe('server output', () => {
	let site = '';
	let output = '';

	beforeAll(async () => {
		output = await expectBuilt('server');
		site = await serve('server', { WPDOCTOR_SECRET: SECRET });
	});

	test('a request a rule matches is redirected before the site, with X-Redirect-By', async () => {
		const response = await get(`${site}/old-page`);
		expect(response.status).toBe(301);
		expect(response.headers.get('location')).toBe('/new-page');
		expect(response.headers.get('x-redirect-by')).toBe('redirection');
	});

	test('a prerendered 404 page is made on demand, so paths with no page are redirected, and others get it', async () => {
		expect(output).toContain(
			'src/pages/404.astro is rendered on demand, so that redirects also reach paths no page answers',
		);
		const missing = await get(`${site}/no-page-and-no-rule`);
		expect(missing.status).toBe(404);
		expect(await missing.text()).toContain('<p id="not-found">not found</p>');
	});

	test('a target WordPress cleans to nothing: the status, with an empty Location', async () => {
		const response = await get(`${site}/amp`);
		expect(response.status).toBe(301);
		expect(response.headers.get('location')).toBe('');
	});

	test('pages are served, and the runtime module works in them', async () => {
		const response = await get(`${site}/`);
		expect(response.status).toBe(200);
		const html = await response.text();
		expect(html).toContain('<p id="home">home</p>');
		expect(html).toContain('<p id="redirected">true</p>');
	});

	test('Astro’s own paths and the site’s exclude are left alone', async () => {
		expect((await get(`${site}/_astro/app.js`)).status).toBe(404);
		expect((await get(`${site}/kept/old-page`)).status).toBe(404);
		expect((await get(`${site}/kept`)).status).toBe(200);
	});

	test('the sync route: signed notifies pull the rules, and the middleware uses them next', async () => {
		const unchanged = await sync(`${site}/_wpdoctor/redirect-sync`);
		expect(unchanged).toEqual({
			id: unchanged.id,
			version: wordpress.current?.version,
			count: RULES.length,
			changed: false,
			uncompilable: [8],
			trailingSlash: { setting: 'ignore', unreachable: [] },
		});

		const rules = [rule(1, '/old-page', '/newer-page'), ...RULES.slice(1)];
		const previous = wordpress.current;
		wordpress.current = await payloadOf(rules, '2027-01-01T00:05:00Z');
		try {
			const changed = await sync(`${site}/_wpdoctor/redirect-sync`);
			expect(changed).toMatchObject({ version: wordpress.current.version, changed: true });
			expect((await get(`${site}/old-page`)).headers.get('location')).toBe('/newer-page');
		} finally {
			wordpress.current = previous;
			await sync(`${site}/_wpdoctor/redirect-sync`);
		}
	});

	test('the sync route refuses what isn’t a signed POST', async () => {
		const unsigned = await fetch(`${site}/_wpdoctor/redirect-sync`, { method: 'POST', body: notifyBody() });
		expect(unsigned.status).toBe(401);
		expect(await unsigned.json()).toMatchObject({ error: 'signature', signature: 'malformed' });
		expect((await notify(`${site}/_wpdoctor/redirect-sync`, 'another-secret-0123456789abcdef0123')).status).toBe(401);
		const read = await get(`${site}/_wpdoctor/redirect-sync`);
		expect(read.status).toBe(405);
		expect(read.headers.get('allow')).toBe('POST');
	});

	test('without WPDOCTOR_SECRET the site still serves, and the sync route answers 503', async () => {
		const unconfigured = await serve('server');
		const answer = await notify(`${unconfigured}/_wpdoctor/redirect-sync`);
		expect(answer.status).toBe(503);
		expect(await answer.json()).toEqual({
			error: 'no-secret',
			message: 'This site has no WPDOCTOR_SECRET to check the signature with.',
		});
		expect((await get(`${unconfigured}/kept`)).status).toBe(200);
		// It can't ask WordPress, so nothing redirects.
		expect((await get(`${unconfigured}/old-page`)).status).toBe(404);
	});
});

describe('middleware: false, with redirectMiddleware() in the site’s own sequence()', () => {
	let site = '';

	beforeAll(async () => {
		await expectBuilt('own-middleware');
		site = await serve('own-middleware', { WPDOCTOR_SECRET: SECRET });
	});

	test('the site’s middleware redirects, with its transformLocation and the integration’s redirectBy', async () => {
		const response = await get(`${site}/old-page`);
		expect(response.status).toBe(301);
		expect(response.headers.get('location')).toBe('https://www.example.com/new-page');
		expect(response.headers.get('x-redirect-by')).toBe('fixture');
	});

	test('in the order the site placed it: its gate first', async () => {
		expect((await get(`${site}/gated`)).status).toBe(403);
	});

	test('the sync route is still there', async () => {
		expect(await sync(`${site}/_wpdoctor/redirect-sync`)).toMatchObject({ count: RULES.length });
	});
});

describe('a base, trailingSlash: always, and a sync path of its own', () => {
	let site = '';

	beforeAll(async () => {
		await expectBuilt('paths');
		site = await serve('paths', { WPDOCTOR_SECRET: SECRET });
	});

	test('the sync route answers at the base and sync path exactly, signed for that path', async () => {
		expect(await sync(`${site}/shop/hooks/redirect-sync.json`)).toMatchObject({ count: RULES.length });
	});

	test('rules are matched against the path as requested, the base included', async () => {
		const response = await get(`${site}/shop/hat/`);
		expect(response.status).toBe(301);
		expect(response.headers.get('location')).toBe('/store/hat/');
	});

	test('a rule Astro’s own redirect keeps from firing is answered as unreachable, as it behaves', async () => {
		const route = `${site}/shop/hooks/redirect-sync.json`;
		const rules = [
			rule(10, '/shop/strict', '/elsewhere'),
			{ ...rule(11, '/shop/loose', '/elsewhere'), ignoreTrailing: true },
			// Redirection's lookup key has no trailing slash.
			{ ...rule(12, '/shop/slashed/', '/elsewhere'), key: '/shop/slashed' },
			rule(13, '^/shop/dated/(\\d+)$', '/elsewhere', true),
		];
		const previous = wordpress.current;
		wordpress.current = await payloadOf(rules, '2027-01-01T00:10:00Z');
		try {
			expect(await sync(route)).toMatchObject({ trailingSlash: { setting: 'always', unreachable: [10, 13] } });

			// Astro adds the slash first, and the strict rules don't match the path it redirects to.
			for (const path of ['/shop/strict', '/shop/dated/2026']) {
				const first = await get(`${site}${path}`);
				expect(first.status).toBe(301);
				expect(first.headers.get('location')).toBe(`${path}/`);
				expect(first.headers.get('x-redirect-by')).toBeNull();
				expect((await get(`${site}${path}/`)).status).toBe(404);
			}
			// The rules that are reachable fire: one after Astro's redirect, one at once.
			expect((await get(`${site}/shop/loose`)).headers.get('location')).toBe('/shop/loose/');
			expect((await get(`${site}/shop/loose/`)).headers.get('location')).toBe('/elsewhere');
			expect((await get(`${site}/shop/slashed/`)).headers.get('location')).toBe('/elsewhere');
		} finally {
			wordpress.current = previous;
			await sync(route);
		}
	});
});

describe('options', () => {
	test('valid options build', async () => {
		await expectBuilt('options', {
			FIXTURE_OPTIONS: JSON.stringify({ wordpressUrl: 'https://cms.example.com', syncPath: '/sync' }),
		});
	});

	test.each([
		[
			'a wordpressUrl that isn’t one',
			{ wordpressUrl: 'cms.example.com' },
			'redirectSync() options: wordpressUrl: wordpressUrl is the address of the WordPress site, starting with https:// or http://, without a user name or password.',
		],
		[
			'a sync path with a trailing slash',
			{ wordpressUrl: 'https://cms.example.com', syncPath: '/sync/' },
			'syncPath: syncPath is "/" and one or more segments',
		],
		['an option that doesn’t exist', { wordpressUrl: 'https://cms.example.com', checkIntervall: 30 }, 'checkIntervall'],
	])('%s: the build stops, saying what is wrong', async (_name, options, message) => {
		const { code, output } = await build('options', { FIXTURE_OPTIONS: JSON.stringify(options) });
		expect(code).not.toBe(0);
		expect(output).toContain(message);
	});

	test('trailingSlash: always with a sync path Astro can’t answer without the slash: the build stops', async () => {
		const { code, output } = await build('options', {
			FIXTURE_OPTIONS: JSON.stringify({ wordpressUrl: 'https://cms.example.com' }),
			FIXTURE_TRAILING_SLASH: 'always',
		});
		expect(code).not.toBe(0);
		expect(output).toContain("with trailingSlash: 'always', Astro answers /_wpdoctor/redirect-sync only at");
	});
});

describe('no options, as astro add writes it: the WordPress address from WPDOCTOR_WORDPRESS_URL', () => {
	beforeAll(async () => {
		await expectBuilt('no-options');
	});

	test('with the variable: the rules are pulled from there, and the site redirects', async () => {
		const site = await serve('no-options', { WPDOCTOR_SECRET: SECRET, WPDOCTOR_WORDPRESS_URL: wordpress.url });
		const synced = await sync(`${site}/_wpdoctor/redirect-sync`);
		expect(synced).toMatchObject({ version: wordpress.current?.version, count: RULES.length });
		expect((await get(`${site}/old-page`)).headers.get('location')).toBe('/new-page');
	});

	test('without it: the site serves, nothing redirects, and the sync route says what to set', async () => {
		const site = await serve('no-options', { WPDOCTOR_SECRET: SECRET, WPDOCTOR_WORDPRESS_URL: '' });
		expect((await get(`${site}/`)).status).toBe(200);
		expect((await get(`${site}/old-page`)).status).toBe(404);
		const refused = await notify(`${site}/_wpdoctor/redirect-sync`);
		expect(refused.status).toBe(502);
		expect(await refused.json()).toEqual({
			error: 'wordpress',
			message:
				"This site has no WordPress address to pull the rules from: set the server environment variable WPDOCTOR_WORDPRESS_URL, or the integration's wordpressUrl option.",
		});
	});
});

describe('static output: no adapter', () => {
	let output = '';

	beforeAll(async () => {
		output = await expectBuilt('static', { WPDOCTOR_SECRET: SECRET });
	});

	test('it builds, and warns that redirects need on-demand rendering', () => {
		expect(output).toContain('Redirects need on-demand rendering: add an adapter');
	});

	test('the runtime module works in prerendered pages, with the rules read at build time', () => {
		const html = readFileSync(join(FIXTURES, 'static/dist/index.html'), 'utf8');
		expect(html).toContain('<p id="old">301 /new-page</p>');
		expect(html).toContain('<p id="page">false</p>');
	});

	test('no sync route is built', () => {
		expect(existsSync(join(FIXTURES, 'static/dist/_wpdoctor'))).toBe(false);
	});
});
