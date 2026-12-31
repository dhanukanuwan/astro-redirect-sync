// The e2e suite, run by e2e/run.mjs with the site and WordPress already up: rules are changed in
// WordPress through Redirection's REST API, as its admin screen does, and the site must follow.
//
// The plugin notifies the site at the end of the request that changed the rules, and the site
// pulls them before it answers the notify. So the site follows within FOLLOW_WITHIN of WordPress's
// answer, not after a checkInterval or pollInterval: those are for instances no notify reaches.
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { SITES, WORDPRESS_URL } from './sites.mjs';

const FOLLOW_WITHIN = 5_000;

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
 * the last answer after FOLLOW_WITHIN.
 */
async function follows(path, expected) {
	const started = Date.now();
	let last;
	while (Date.now() - started < FOLLOW_WITHIN) {
		last = await answer(path);
		if (last.status === expected.status && (expected.location === undefined || last.location === expected.location)) {
			return Date.now() - started;
		}
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	expect(last, `${path} after ${String(FOLLOW_WITHIN)} ms`).toEqual({ location: null, ...expected });
	return FOLLOW_WITHIN;
}

/** The plugin's record of its last notify to the site. */
function status() {
	const rows = JSON.parse(wp('wpdoctor', 'redirects', 'status', '--format=json'));
	return rows.find((row) => row.frontend === site.frontend);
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
		expect(status()).toMatchObject({ result: 'ok', attempt: 0, rules: 1, skipped: 0 });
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
		expect(status()).toMatchObject({ result: 'ok', rules: 0 });
	});

	test('a rule for an excluded path: the site has it, and still answers the path itself', async () => {
		await create('/api/status', '/elsewhere/');
		await create('/contact/', '/elsewhere/');
		await follows('/contact/', { status: 301, location: '/elsewhere/' });
		expect(status()).toMatchObject({ result: 'ok', rules: 2 });

		const response = await fetch(`${site.local}/api/status`, { redirect: 'manual' });
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ ok: true });
	});

	test('WordPress logged nothing: no error, warning, notice or deprecation', () => {
		const log = wp(
			'eval',
			"echo file_exists( WP_CONTENT_DIR . '/debug.log' ) ? file_get_contents( WP_CONTENT_DIR . '/debug.log' ) : '';",
		);
		expect(log).toBe('');
	});
});
