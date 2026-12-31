// Parity harness: Redirection's PHP and our TypeScript matcher must give the
// same answer for every rule set and URL in the corpus.
//
//   pnpm parity                      runs the PHP side in wp-env, then compares
//   pnpm parity --php-results FILE   compares against saved PHP output
//   pnpm parity --corpus FILE        uses the corpus in FILE instead of parity/corpus.mjs
//   pnpm parity --out DIR            writes corpus.json, php-results.txt and
//                                    differences.json to DIR instead of parity/out
//   pnpm parity --update-contract    writes contract/ from this run (see below)
//
// A corpus file has the shape parity/corpus.mjs builds: { sets: [{ rules }], urls }.
// wp-env only sees the repository's parity folder, so when DIR is elsewhere the PHP
// side reads a temporary copy of the corpus in parity/out, removed after it ran.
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
// contract/ holds the test data the WordPress plugin is held to (parity/lib/contract.mjs). On the
// built-in corpus and the Redirection release .wp-env.json pins, the run also fails unless
// contract/ matches what this run built and Redirection resolved; --update-contract rewrites it.
//
// Exit codes: 0 no differences (or only known ones), 1 differences, 2 bad options
// or corpus, or the PHP side's output is missing, doesn't answer the whole
// corpus, or came from another release or code tree than expected.
//
// Build the package first (pnpm build): this imports its dist.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCorpus } from './corpus.mjs';
import {
	compare,
	completenessProblems,
	environmentProblems,
	expectedEnvironment,
	involvedRules,
	parsePhpOutput,
} from './lib/compare.mjs';
import { corpusContract, rulesContract, staleFiles, writeContract } from './lib/contract.mjs';
import { classifyDifferences, KNOWN_DIFFERENCES } from './lib/known-differences.mjs';
import { pinnedRelease } from './lib/redirection-releases.mjs';
import { parityOptions, readCorpus, wpEnvPath } from './lib/run-options.mjs';

const root = new URL('../', import.meta.url);
const parityDir = fileURLToPath(new URL('parity/', root));

let options;
let expected;
let corpus;
try {
	// pnpm runs scripts from the repository root; INIT_CWD is where it was called from.
	options = parityOptions(process.argv.slice(2), process.env.INIT_CWD ?? process.cwd());
	expected = expectedEnvironment(process.env);
	corpus = options.corpus ? readCorpus(options.corpus) : buildCorpus();
} catch (error) {
	console.error(`parity: ${error.message}`);
	process.exit(2);
}

const outDir = options.out ?? join(parityDir, 'out');
mkdirSync(outDir, { recursive: true });
// A list left from an earlier failing run would be uploaded as this run's.
rmSync(join(outDir, 'differences.json'), { force: true });

const matcher = await import(new URL('packages/astro-redirect-sync/dist/matcher/index.js', root).href);

const corpusFile = join(outDir, 'corpus.json');
writeFileSync(corpusFile, JSON.stringify(corpus));

let raw;
if (options.phpResults) {
	raw = readFileSync(options.phpResults, 'utf8');
} else {
	raw = runPhp();
	writeFileSync(join(outDir, 'php-results.txt'), raw);
}

/** Runs the PHP side on the corpus and returns everything it printed. */
function runPhp() {
	const run = (command, args) =>
		execFileSync(command, args, {
			cwd: root,
			encoding: 'utf8',
			maxBuffer: 1024 * 1024 * 1024,
			stdio: ['ignore', 'pipe', 'inherit'],
		});

	const custom = process.env.PARITY_WP?.trim();
	if (custom) {
		const [command, ...args] = custom.split(/\s+/);
		return run(command, [...args, 'eval-file', join(parityDir, 'php/run.php'), corpusFile]);
	}

	let seen = wpEnvPath(corpusFile, parityDir);
	const copy = seen === null ? join(parityDir, 'out', `corpus-${process.pid}.json`) : null;
	if (copy !== null) {
		mkdirSync(join(parityDir, 'out'), { recursive: true });
		writeFileSync(copy, JSON.stringify(corpus));
		seen = wpEnvPath(copy, parityDir);
	}
	try {
		return run('pnpm', ['exec', 'wp-env', 'run', 'cli', 'wp', 'eval-file', 'wp-content/parity/php/run.php', seen]);
	} finally {
		if (copy !== null) {
			rmSync(copy, { force: true });
		}
	}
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
	const listed = unknown.map((d) => ({ ...d, rules: involvedRules(d) }));
	writeFileSync(join(outDir, 'differences.json'), JSON.stringify(listed, null, 2));
	for (const d of listed.slice(0, 25)) {
		console.log(
			`\n${d.url}\n  rules: ${JSON.stringify(d.rules)}\n  php:   ${JSON.stringify(d.php)}\n  ts:    ${JSON.stringify(d.ts)}`,
		);
	}
	console.error(`\nparity: ${unknown.length} differences (all in ${join(outDir, 'differences.json')})`);
	failed = true;
}
// A known difference must show up on the built-in corpus, which holds a case for each. Another
// corpus may simply not have one.
for (const id of options.corpus ? [] : missing) {
	console.error(
		`parity: the known difference "${id}" applies to Redirection ${php.redirection} but didn't show up: the corpus lost the case that shows it, or this release behaves differently than recorded.`,
	);
	failed = true;
}

// The contract is defined by the built-in corpus on the pinned release, whichever code tree.
const contractDir = fileURLToPath(new URL('contract/', root));
const pinned = pinnedRelease(JSON.parse(readFileSync(new URL('.wp-env.json', root), 'utf8')));
if (options.corpus === null && php.redirection === pinned) {
	const wanted = { 'corpus.json': corpusContract(corpus), 'rules.json': rulesContract(php) };
	if (options.updateContract && !failed) {
		const changed = writeContract(contractDir, wanted);
		console.log(`parity: contract/ ${changed.length > 0 ? `updated: ${changed.join(', ')}` : 'already up to date'}`);
	} else if (!options.updateContract) {
		const stale = staleFiles(contractDir, wanted);
		if (stale.length > 0) {
			console.error(
				`parity: contract/${stale.join(', contract/')} differs from this run. If the change is intended, run pnpm parity --update-contract, then refresh the plugin repository's copy.`,
			);
			failed = true;
		} else {
			console.log('parity: contract/ matches this run');
		}
	}
} else if (options.updateContract) {
	console.error(
		`parity: contract/ is written only from the built-in corpus on Redirection ${pinned}, the release .wp-env.json pins.`,
	);
	process.exit(2);
}

if (failed) {
	process.exit(1);
}
console.log(differences.length > 0 ? 'parity: no differences other than known ones' : 'parity: no differences');
