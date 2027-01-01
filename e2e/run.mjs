// The e2e suite: an example site and WordPress, with Redirection and the WPDoctor plugin, talking
// to each other for real. Rules are created, edited and deleted through Redirection's REST API,
// the plugin notifies the site, and the suite checks what the site answers.
//
//   pnpm e2e node         examples/astro-node, the Node adapter and memory()
//   pnpm e2e cloudflare   examples/astro-cloudflare, in workerd through `astro preview`, and
//                         Workers KV (cloudflareKV())
//
// It runs, in order:
//   1. Gets the plugin into e2e/.plugin, unless it is there already (scripts/e2e-plugin.sh; set
//      E2E_PLUGIN_FRESH=1 to get it again).
//   2. Builds the packages and the example site.
//   3. Starts the e2e wp-env (.wp-env.e2e.json, http://localhost:8892) and resets its database.
//      Then Redirection's tables, the example as the plugin's only frontend, and an application
//      password for the suite's REST requests. WordPress reaches the site through
//      e2e/wordpress/frontends.php.
//   4. Serves the example site, with the secret WordPress has, and an empty store.
//   5. Runs the suite (e2e/*.test.mjs, vitest.e2e.config.ts) against both, then stops the site.
//
// wp-env keeps running afterwards. Stop it with: pnpm wp-env --config=.wp-env.e2e.json stop
//
// Needs Docker, and read access to the plugin's repository for step 1 (see scripts/e2e-plugin.sh).
import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SITES, WORDPRESS_URL } from './sites.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const wpEnv = join(root, 'node_modules/.bin/wp-env');
const PLUGIN = 'e2e/.plugin/wpdoctor-redirection-sync-for-astro/wpdoctor-redirection-sync-for-astro.php';
// On Linux the containers reach the machine through Docker's bridge, so the site must listen
// there too. Docker Desktop forwards host.docker.internal to the machine's loopback.
const HOST = process.platform === 'linux' ? '0.0.0.0' : '127.0.0.1';

const name = process.argv[2];
const site = SITES[name];
if (site === undefined) {
	console.error(`usage: node e2e/run.mjs <${Object.keys(SITES).join('|')}>`);
	process.exit(2);
}

function step(text) {
	console.log(`\n== ${text}`);
}

function run(command, args, options = {}) {
	return execFileSync(command, args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...options });
}

/** Runs a command and stops the run with its output when it fails. */
function must(what, command, args, options = {}) {
	try {
		return run(command, args, options);
	} catch (error) {
		console.error(`${error.stdout ?? ''}${error.stderr ?? ''}`);
		console.error(`e2e: FAIL: ${what}`);
		process.exit(1);
	}
}

/** WP-CLI in the e2e wp-env, with its output. */
function wp(...args) {
	return must(`wp ${args.join(' ')}`, wpEnv, ['--config=.wp-env.e2e.json', 'run', 'cli', 'wp', ...args]).trim();
}

step('The plugin');
if (process.env.E2E_PLUGIN_FRESH === '1' || !existsSync(join(root, PLUGIN))) {
	must('could not get the plugin (scripts/e2e-plugin.sh)', 'sh', ['scripts/e2e-plugin.sh'], { stdio: 'inherit' });
} else {
	console.log('  e2e/.plugin is there already (E2E_PLUGIN_FRESH=1 gets it again)');
}

step(`Build the packages and ${site.dir}`);
must('the packages did not build', 'pnpm', ['build']);
must(`${site.dir} did not build`, 'pnpm', ['--dir', site.dir, 'build']);
console.log('  built');

step('WordPress');
must('could not start the e2e wp-env', wpEnv, ['--config=.wp-env.e2e.json', 'start']);
must('could not reset its database', wpEnv, ['--config=.wp-env.e2e.json', 'clean', 'development']);
wp('redirection', 'database', 'install');
// The suite's last test reads it: it must stay empty.
wp('eval', "if ( file_exists( WP_CONTENT_DIR . '/debug.log' ) ) { unlink( WP_CONTENT_DIR . '/debug.log' ); }");
wp('option', 'update', 'wpdoctor_frontends', JSON.stringify([site.frontend]), '--format=json');
const password = wp('user', 'application-password', 'create', 'admin', `e2e-${Date.now()}`, '--porcelain');
console.log(
	`  ${WORDPRESS_URL}, with Redirection and the plugin ${wp('plugin', 'get', 'wpdoctor-redirection-sync-for-astro', '--field=version')}`,
);
console.log(`  frontend: ${site.frontend}`);

step(`Serve ${site.dir}`);
site.prepare?.(join(root, site.dir));
const server = spawn(site.serve.command, site.serve.args(HOST), {
	cwd: join(root, site.dir),
	env: { ...process.env, ...site.serve.env(HOST), ASTRO_TELEMETRY_DISABLED: '1' },
	stdio: ['ignore', 'pipe', 'pipe'],
});
let serverOutput = '';
server.stdout.on('data', (chunk) => (serverOutput += chunk));
server.stderr.on('data', (chunk) => (serverOutput += chunk));
const stopServer = () => {
	if (server.exitCode === null) {
		server.kill();
	}
};
process.on('exit', stopServer);
process.on('SIGINT', () => process.exit(130));
process.on('SIGTERM', () => process.exit(143));

let up = false;
for (let attempt = 0; attempt < 300 && server.exitCode === null; attempt += 1) {
	try {
		await fetch(site.local);
		up = true;
		break;
	} catch {
		await new Promise((resolve) => setTimeout(resolve, 200));
	}
}
if (!up) {
	console.error(serverOutput);
	console.error(`e2e: FAIL: ${site.dir} did not start`);
	process.exit(1);
}
console.log(`  ${site.local}`);

step('The suite');
const vitest = spawn('pnpm', ['exec', 'vitest', 'run', '--config', 'vitest.e2e.config.ts'], {
	cwd: root,
	env: { ...process.env, E2E_SITE: name, E2E_APP_PASSWORD: password },
	stdio: 'inherit',
});
const code = await new Promise((resolve) => vitest.on('exit', (exit) => resolve(exit ?? 1)));
if (code !== 0) {
	console.error(`\nThe site's output:\n${serverOutput}`);
	console.error('e2e: FAIL: the suite failed');
}
stopServer();
console.log('\nwp-env keeps running. Stop it with: pnpm wp-env --config=.wp-env.e2e.json stop');
process.exit(code);
