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
// To run another Redirection release or its refactored code tree, see
// parity/use-redirection.mjs. Differences that an older release has on purpose
// are listed in parity/lib/known-differences.mjs; only others fail the run.
//
// PARITY_EXPECT_REDIRECTION (a release such as 5.10.1) and PARITY_EXPECT_REFACTOR
// (true or false) make the run fail unless the PHP side ran that release and
// code tree. The CI matrix sets both.
//
// Exit codes: 0 no differences (or only known ones), 1 differences, 2 the PHP
// side's output is missing, doesn't answer the whole corpus, or came from
// another release or code tree than expected.
//
// Build the package first (pnpm build): this imports its dist.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { buildCorpus } from './corpus.mjs';
import {
	compare,
	completenessProblems,
	environmentProblems,
	expectedEnvironment,
	parsePhpOutput,
} from './lib/compare.mjs';
import { classifyDifferences, KNOWN_DIFFERENCES } from './lib/known-differences.mjs';

const root = new URL('../', import.meta.url);
const outDir = new URL('parity/out/', root);
mkdirSync(outDir, { recursive: true });
// A list left from an earlier failing run would be uploaded as this run's.
rmSync(new URL('differences.json', outDir), { force: true });

const matcher = await import(new URL('packages/astro-redirect-sync/dist/index.js', root).href);

const corpus = buildCorpus();
writeFileSync(new URL('corpus.json', outDir), JSON.stringify(corpus));

let expected;
try {
	expected = expectedEnvironment(process.env);
} catch (error) {
	console.error(`parity: ${error.message}`);
	process.exit(2);
}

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

const problems = [...environmentProblems(php, expected), ...completenessProblems(corpus, php)];
if (problems.length > 0) {
	for (const problem of problems.slice(0, 25)) {
		console.error(`parity: ${problem}`);
	}
	console.error(`parity: the PHP side's output can't be compared (${problems.length} problems).`);
	process.exit(2);
}

const { compared, differences } = compare(corpus, php, matcher);

const { known, unknown, missing } = classifyDifferences(differences, php.redirection);

const tree = php.refactor ? ', refactored code tree' : '';
console.log(`parity: Redirection ${php.redirection}${tree} on PHP ${php.php}`);
console.log(`parity: ${php.sets.length} rule sets × ${corpus.urls.length} URLs = ${compared} answers compared`);
for (const [id, count] of Object.entries(known)) {
	const { description } = KNOWN_DIFFERENCES.find((candidate) => candidate.id === id);
	console.log(`parity: ${count} known differences "${id}": ${description}`);
}

let failed = false;
if (unknown.length > 0) {
	writeFileSync(new URL('differences.json', outDir), JSON.stringify(unknown, null, 2));
	for (const d of unknown.slice(0, 25)) {
		console.log(
			`\n${d.url}\n  rules: ${JSON.stringify(d.rules)}\n  php:   ${JSON.stringify(d.php)}\n  ts:    ${JSON.stringify(d.ts)}`,
		);
	}
	console.error(`\nparity: ${unknown.length} differences (all in parity/out/differences.json)`);
	failed = true;
}
for (const id of missing) {
	console.error(
		`parity: the known difference "${id}" applies to Redirection ${php.redirection} but didn't show up: the corpus lost the case that shows it, or this release behaves differently than recorded.`,
	);
	failed = true;
}
if (failed) {
	process.exit(1);
}
console.log(differences.length > 0 ? 'parity: no differences other than known ones' : 'parity: no differences');
