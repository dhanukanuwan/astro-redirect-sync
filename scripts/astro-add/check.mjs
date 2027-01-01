// For scripts/astro-add.sh: checks the site that `astro add` configured. Run from the site's
// folder, after its build: node check.mjs <payload.json>
//
// The site is served twice with the secret, as the WordPress plugin's notify needs it:
// 1. Without WPDOCTOR_WORDPRESS_URL: the pages are served, and the sync route answers 502, naming
//    the variable to set.
// 2. With it, pointing at a stand-in WordPress that answers with the payload and takes reports: a
//    signed notify is accepted, the site pulls the rules and reports them, and redirects with them.
// The notify is signed with the @wpdoctor/astro-redirect-sync-core the site installed.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const SECRET = 'astro-add-secret-0123456789abcdef0123456789abcdef';
const ID = '0123456789abcdef0123456789abcdef';
const BODY = JSON.stringify({ event: 'redirects.changed', id: ID });
const SYNC = '/_wpdoctor/redirect-sync';
const REPORT = '/wp-json/wpdoctor/v1/redirects/report';

const payload = JSON.parse(readFileSync(process.argv[2], 'utf8')).payload;
const require = createRequire(`${process.cwd()}/package.json`);
const { sign } = await import(pathToFileURL(require.resolve('@wpdoctor/astro-redirect-sync-core')).href);

function fail(message) {
	console.error(`astro-add: FAIL: ${message}`);
	process.exit(1);
}

function listen(server) {
	return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

/** The reports the site sent the stand-in WordPress. */
const reports = [];

const wordpress = createServer((request, response) => {
	const signed = request.headers['x-wpdoctor-signature'] !== undefined;
	if (signed && request.method === 'POST' && request.url === REPORT) {
		let body = '';
		request.on('data', (chunk) => (body += chunk));
		request.on('end', () => {
			reports.push(JSON.parse(body));
			response.writeHead(200, { 'content-type': 'application/json' });
			response.end('{"recorded":true}');
		});
		return;
	}
	response.writeHead(signed ? 200 : 401, { 'content-type': 'application/json' });
	response.end(signed ? JSON.stringify(payload) : '{"code":"rest_forbidden"}');
});
const wordpressUrl = `http://127.0.0.1:${String(await listen(wordpress))}`;

/** Serves the build, and gives its address and a way to stop it. */
async function serve(env) {
	const probe = createServer();
	const port = await listen(probe);
	await new Promise((resolve) => probe.close(resolve));
	const child = spawn(process.execPath, ['dist/server/entry.mjs'], {
		env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), WPDOCTOR_SECRET: SECRET, ...env },
		stdio: 'ignore',
	});
	const url = `http://127.0.0.1:${String(port)}`;
	for (let attempt = 0; attempt < 100; attempt += 1) {
		try {
			await fetch(url);
			return { url, stop: () => child.kill() };
		} catch {
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
	}
	child.kill();
	fail('the built site did not start');
}

async function notify(site) {
	const headers = await sign(SECRET, { method: 'POST', path: SYNC, body: BODY });
	const response = await fetch(`${site}${SYNC}`, {
		method: 'POST',
		headers: { 'content-type': 'application/json', ...headers },
		body: BODY,
	});
	return { status: response.status, body: await response.json() };
}

const bare = await serve({ WPDOCTOR_WORDPRESS_URL: '' });
try {
	const page = await fetch(bare.url);
	if (page.status !== 200) fail(`the home page answered ${String(page.status)}`);
	const answer = await notify(bare.url);
	if (
		answer.status !== 502 ||
		answer.body.error !== 'wordpress' ||
		!answer.body.message.includes('WPDOCTOR_WORDPRESS_URL')
	) {
		fail(
			`without WPDOCTOR_WORDPRESS_URL the sync route answered ${String(answer.status)} ${JSON.stringify(answer.body)}`,
		);
	}
	console.log(
		`  without WPDOCTOR_WORDPRESS_URL: the pages are served; the sync route answers 502: ${answer.body.message}`,
	);
} finally {
	bare.stop();
}

const configured = await serve({ WPDOCTOR_WORDPRESS_URL: wordpressUrl });
try {
	const answer = await notify(configured.url);
	if (answer.status !== 202 || answer.body.id !== ID) {
		fail(`with WPDOCTOR_WORDPRESS_URL the sync route answered ${String(answer.status)} ${JSON.stringify(answer.body)}`);
	}
	for (let attempt = 0; attempt < 100 && reports.length === 0; attempt += 1) {
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	const [report] = reports;
	if (report?.id !== ID || report.count !== payload.rules.length) {
		fail(`with WPDOCTOR_WORDPRESS_URL the site reported ${JSON.stringify(report ?? null)}`);
	}
	const redirect = await fetch(`${configured.url}/old-page`, { redirect: 'manual' });
	const location = redirect.headers.get('location');
	if (redirect.status !== 301 || location !== '/new-page') {
		fail(`/old-page answered ${String(redirect.status)} ${String(location)}, expected 301 /new-page`);
	}
	console.log(
		`  with WPDOCTOR_WORDPRESS_URL: the sync route answered 202, then pulled and reported ${String(report.count)} rules; /old-page → 301 ${location}`,
	);
} finally {
	configured.stop();
	wordpress.close();
}
