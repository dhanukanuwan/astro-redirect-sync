// Parity harness: Redirection's PHP and our TypeScript matcher must give the
// same answer for every rule set and URL in the corpus.
//
//   pnpm parity                      runs the PHP side in wp-env, then compares
//   pnpm parity --php-results FILE   compares against saved PHP output
//
// Without Docker, point PARITY_WP at any WP-CLI command for a WordPress site
// with Redirection active, for example wp-env's local PHP runtime:
//   PARITY_WP="php wp-cli.phar --path=$HOME/.wp-env/<site>/php" pnpm parity
//
// Exit codes: 0 no differences, 1 differences, 2 the PHP side's output is
// missing or doesn't answer the whole corpus.
//
// Build the package first (pnpm build): this imports its dist.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { buildCorpus } from './corpus.mjs';
import { compare, completenessProblems, parsePhpOutput } from './lib/compare.mjs';

const root = new URL('../', import.meta.url);
const outDir = new URL('parity/out/', root);
mkdirSync(outDir, { recursive: true });
// A list left from an earlier failing run would be uploaded as this run's.
rmSync(new URL('differences.json', outDir), { force: true });

const matcher = await import(new URL('packages/astro-redirect-sync/dist/index.js', root).href);

const corpus = buildCorpus();
writeFileSync(new URL('corpus.json', outDir), JSON.stringify(corpus));

const savedIndex = process.argv.indexOf('--php-results');
let raw;
if (savedIndex !== -1) {
	raw = readFileSync(process.argv[savedIndex + 1], 'utf8');
} else {
	const custom = process.env.PARITY_WP?.trim();
	const [command, ...args] = custom
		? [
				...custom.split(/\s+/),
				'eval-file',
				new URL('parity/php/run.php', root).pathname,
				new URL('corpus.json', outDir).pathname,
			]
		: [
				'pnpm',
				'exec',
				'wp-env',
				'run',
				'cli',
				'wp',
				'eval-file',
				'wp-content/parity/php/run.php',
				'wp-content/parity/out/corpus.json',
			];
	raw = execFileSync(command, args, {
		cwd: root,
		encoding: 'utf8',
		maxBuffer: 256 * 1024 * 1024,
		stdio: ['ignore', 'pipe', 'inherit'],
	});
	writeFileSync(new URL('php-results.txt', outDir), raw);
}

const php = parsePhpOutput(raw);
if (php === null) {
	console.error('parity: no results from the PHP side.');
	process.exit(2);
}

const problems = completenessProblems(corpus, php);
if (problems.length > 0) {
	for (const problem of problems.slice(0, 25)) {
		console.error(`parity: ${problem}`);
	}
	console.error(`parity: the PHP side did not answer the whole corpus (${problems.length} problems).`);
	process.exit(2);
}

const { compared, differences } = compare(corpus, php, matcher);

console.log(`parity: Redirection ${php.redirection} on PHP ${php.php}`);
console.log(`parity: ${php.sets.length} rule sets × ${corpus.urls.length} URLs = ${compared} answers compared`);

if (differences.length > 0) {
	writeFileSync(new URL('differences.json', outDir), JSON.stringify(differences, null, 2));
	for (const d of differences.slice(0, 25)) {
		console.log(
			`\n${d.url}\n  rules: ${JSON.stringify(d.rules)}\n  php:   ${JSON.stringify(d.php)}\n  ts:    ${JSON.stringify(d.ts)}`,
		);
	}
	console.error(`\nparity: ${differences.length} differences (all in parity/out/differences.json)`);
	process.exit(1);
}
console.log('parity: no differences');
