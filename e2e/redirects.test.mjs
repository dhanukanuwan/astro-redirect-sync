// The e2e suite, run by e2e/run.mjs with the site and WordPress already up: rules are changed in
// WordPress through Redirection's REST API, as its admin screen does, and the site must follow.
//
// The plugin notifies the site at the end of the request that changed the rules; the site accepts
// the notify at once, then pulls the rules and reports the sync to WordPress. So the site follows
// within FOLLOW_WITHIN of WordPress's answer, not after a checkInterval or pollInterval: those are
// for instances no notify reaches.
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, test } from 'vitest';
import { SECRET, SITES, WORDPRESS_URL } from './sites.mjs';

const FOLLOW_WITHIN = 5_000;
/** The examples' checkInterval, the default: seconds between an instance's checks of the store. */
const CHECK_INTERVAL = 30_000;
/** The store's keys (packages/astro-redirect-sync/src/runtime/store.ts). */
const VERSION_KEY = 'redirect-sync:version';
const RULES_PREFIX = 'redirect-sync:rules:';

const site = SITES[process.env.E2E_SITE ?? ''];
const password = process.env.E2E_APP_PASSWORD ?? '';
if (site === undefined || password === '') {
	throw new Error('Run the e2e suite with e2e/run.mjs, which sets E2E_SITE and E2E_APP_PASSWORD.');
}

const root = fileURLToPath(new URL('../', import.meta.url));
const authorization = `Basic ${Buffer.from(`admin:${password}`).toString('base64')}`;

/** WP-CLI in the e2e wp-env, with its output. */
function wp(...args) {
	return execFileSync(
		join(root, 'node_modules/.bin/wp-env'),
		['--config=.wp-env.e2e.json', 'run', 'cli', 'wp', ...args],
		{
			cwd: root,
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'ignore'],
		},
	).trim();
}

/** A request to one of Redirection's REST routes, as an administrator. */
async function redirection(method, route, body) {
	const response = await fetch(`${WORDPRESS_URL}/wp-json/redirection/v1${route}`, {
		method,
		headers: { authorization, 'content-type': 'application/json' },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	const text = await response.text();
	if (!response.ok) {
		throw new Error(`${method} ${route}: ${String(response.status)} ${text}`);
	}
	return JSON.parse(text);
}

/** A rule's details, as Redirection's editor sends them: an exact URL to a target, 301. */
function details(url, target) {
	return {
		url,
		action_type: 'url',
		action_code: 301,
		action_data: { url: target },
		match_type: 'url',
		// "Redirections", the group Redirection's database install creates.
		group_id: 1,
	};
}

/** Creates a rule, and gives its ID. */
async function create(url, target) {
	const { items } = await redirection('POST', '/redirect', details(url, target));
	const created = items.find((item) => item.url === url);
	if (created === undefined) {
		throw new Error(`Redirection listed no rule for ${url} after creating it`);
	}
	return created.id;
}

/** What the site answers for a path: its status and Location. */
async function answer(path) {
	const response = await fetch(`${site.local}${path}`, { redirect: 'manual' });
	await response.arrayBuffer();
	return { status: response.status, location: response.headers.get('location') };
}

/**
 * Asks the site for a path until it answers as expected, and gives how long that took. Fails with
 * the last answer after `within` milliseconds.
 */
async function follows(path, expected, within = FOLLOW_WITHIN) {
	const started = Date.now();
	let last;
	while (Date.now() - started < within) {
		last = await answer(path);
		if (last.status === expected.status && (expected.location === undefined || last.location === expected.location)) {
			return Date.now() - started;
		}
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	expect(last, `${path} after ${String(within)} ms`).toEqual({ location: null, ...expected });
	return within;
}

/** The plugin's record of its last notify to the site. */
function status() {
	const rows = JSON.parse(wp('wpdoctor', 'redirects', 'status', '--format=json'));
	return rows.find((row) => row.frontend === site.frontend);
}

/**
 * The plugin's record once the site's report has come: the site uses the rules just before it
 * reports, so the record can be a moment behind the redirects.
 */
async function reported(expected) {
	let last;
	for (const started = Date.now(); Date.now() - started < FOLLOW_WITHIN;) {
		last = status();
		if (last?.result !== 'pending') {
			break;
		}
		await new Promise((resolve) => setTimeout(resolve, 250));
	}
	expect(last).toMatchObject(expected);
}

/** The site's Workers KV namespace, through Miniflare's Local Explorer, which answers on loopback. */
const kv = {
	async namespace() {
		const response = await fetch(`${site.local}/cdn-cgi/local/explorer/api/storage/kv/namespaces`);
		const { result } = await response.json();
		const found = result.find((namespace) => namespace.title === site.kv);
		if (found === undefined) {
			throw new Error(`The preview has no KV namespace bound as ${site.kv}`);
		}
		return `${site.local}/cdn-cgi/local/explorer/api/storage/kv/namespaces/${encodeURIComponent(found.id)}`;
	},
	async get(namespace, key) {
		const response = await fetch(`${namespace}/values/${encodeURIComponent(key)}`);
		return response.status === 404 ? null : response.text();
	},
	async put(namespace, key, value) {
		const response = await fetch(`${namespace}/values/${encodeURIComponent(key)}`, {
			method: 'PUT',
			headers: { 'content-type': 'application/octet-stream' },
			body: value,
		});
		if (!response.ok) {
			throw new Error(`KV ${key}: ${String(response.status)} ${await response.text()}`);
		}
	},
};

/** WordPress's rules, from its rules endpoint, signed as the site signs its request. */
async function wordpressRules() {
	const { sign } = await import(pathToFileURL(join(root, 'packages/astro-redirect-sync-core/dist/index.js')).href);
	const path = '/wp-json/wpdoctor/v1/redirects';
	const response = await fetch(`${WORDPRESS_URL}${path}`, {
		headers: await sign(SECRET, { method: 'GET', path, body: '' }),
	});
	const text = await response.text();
	if (!response.ok) {
		throw new Error(`GET ${path}: ${String(response.status)} ${text}`);
	}
	return { text, version: JSON.parse(text).version };
}

function sleep(milliseconds) {
	return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

describe(`${site.dir} with WordPress`, () => {
	let id = 0;

	test('before any rule: the site serves its pages, and its 404 page for the rest', async () => {
		expect(await answer('/')).toEqual({ status: 200, location: null });
		expect(await answer('/about/')).toEqual({ status: 404, location: null });
	});

	test('a rule created in WordPress: the site redirects at once, and the plugin records the sync', async () => {
		id = await create('/about/', '/company/');
		const took = await follows('/about/', { status: 301, location: '/company/' });
		console.log(`  created: followed in ${String(took)} ms`);

		const response = await fetch(`${site.local}/about/`, { redirect: 'manual' });
		expect(response.headers.get('x-redirect-by')).toBe('redirection');
		await reported({ result: 'ok', attempt: 0, rules: 1, skipped: 0 });
	});

	test('the rule edited: the site follows the new target', async () => {
		await redirection('POST', `/redirect/${String(id)}`, details('/about/', '/team/'));
		const took = await follows('/about/', { status: 301, location: '/team/' });
		console.log(`  edited: followed in ${String(took)} ms`);
	});

	test('the rule deleted: the path is the site’s again', async () => {
		await redirection('POST', '/bulk/redirect/delete', { items: [id] });
		const took = await follows('/about/', { status: 404 });
		console.log(`  deleted: followed in ${String(took)} ms`);
		await reported({ result: 'ok', rules: 0 });
	});

	test('a rule for an excluded path: the site has it, and still answers the path itself', async () => {
		await create('/api/status', '/elsewhere/');
		await create('/contact/', '/elsewhere/');
		await follows('/contact/', { status: 301, location: '/elsewhere/' });
		await reported({ result: 'ok', rules: 2 });

		const response = await fetch(`${site.local}/api/status`, { redirect: 'manual' });
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ ok: true });
	});

	// Another location synced: its isolate wrote the rules, then the version key, and this one, on
	// its own KV edge, sees the version key before the rules have reached it. Only for a site with
	// Workers KV, defined only there so no run skips it.
	if (site.kv !== undefined) {
		test(
			'Workers KV: the version key seen before its rules: the rules in use are kept until they arrive',
			{ timeout: 3 * CHECK_INTERVAL },
			async () => {
				const namespace = await kv.namespace();
				const before = await kv.get(namespace, VERSION_KEY);
				expect(before).not.toBeNull();

				// A change that no notify reaches this site with.
				wp('option', 'update', 'wpdoctor_frontends', '[]', '--format=json');
				try {
					await create('/later/', '/arrived/');
					const { text, version } = await wordpressRules();
					expect(version).not.toBe(before);
					await kv.put(namespace, VERSION_KEY, version);

					// Longer than checkInterval: the site checks the store at least once, finds no
					// rules for that version, and keeps answering with the rules it has.
					const until = Date.now() + CHECK_INTERVAL + 5_000;
					while (Date.now() < until) {
						expect(await answer('/later/')).toEqual({ status: 404, location: null });
						expect(await answer('/contact/')).toEqual({ status: 301, location: '/elsewhere/' });
						await sleep(1_000);
					}

					await kv.put(namespace, `${RULES_PREFIX}${version}`, text);
					const took = await follows('/later/', { status: 301, location: '/arrived/' }, CHECK_INTERVAL + 5_000);
					console.log(`  the rules arrived: used ${String(took)} ms later`);
					expect(await answer('/contact/')).toEqual({ status: 301, location: '/elsewhere/' });
				} finally {
					wp('option', 'update', 'wpdoctor_frontends', JSON.stringify([site.frontend]), '--format=json');
				}
			},
		);
	}

	test('WordPress logged nothing: no error, warning, notice or deprecation', () => {
		const log = wp(
			'eval',
			"echo file_exists( WP_CONTENT_DIR . '/debug.log' ) ? file_get_contents( WP_CONTENT_DIR . '/debug.log' ) : '';",
		);
		expect(log).toBe('');
	});
});
