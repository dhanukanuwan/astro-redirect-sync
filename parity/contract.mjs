// Checks contract/ without WordPress: corpus.json must be what parity/corpus.mjs builds,
// rules.json must answer that corpus set by set, rule by rule, signing.json must be the vectors
// parity/lib/signing.mjs builds, and payload.json the example parity/lib/payload.mjs builds, which
// must account for its rows. The parity run checks rules.json against Redirection itself, and
// `pnpm parity --update-contract` rewrites corpus.json and rules.json.
//
// Usage: pnpm contract:check
//        pnpm contract:update    rewrites signing.json and payload.json, which need no WordPress
// Exit codes: 0 up to date (or updated), 1 out of date or unreadable, 2 bad options.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { buildCorpus } from './corpus.mjs';
import { corpusContract, rulesProblems, staleFiles, writeContract } from './lib/contract.mjs';
import { exampleProblems, payloadContract, payloadExample } from './lib/payload.mjs';
import { signingContract } from './lib/signing.mjs';

let values;
try {
	({ values } = parseArgs({ options: { update: { type: 'boolean' } }, strict: true, allowPositionals: false }));
} catch (error) {
	console.error(`contract: ${error.message}`);
	process.exit(2);
}

const dir = fileURLToPath(new URL('../contract/', import.meta.url));
const generated = { 'signing.json': signingContract(), 'payload.json': payloadContract() };

if (values.update) {
	const changed = writeContract(dir, generated);
	console.log(
		`contract: ${changed.length > 0 ? `wrote contract/${changed.join(', contract/')}` : 'signing.json and payload.json already up to date'}`,
	);
	process.exit(0);
}

const corpus = buildCorpus();
const problems = [];
let stale = false;

if (staleFiles(dir, { 'corpus.json': corpusContract(corpus) }).length > 0) {
	problems.push('contract/corpus.json is not what parity/corpus.mjs builds');
	stale = true;
}

let rules;
try {
	rules = JSON.parse(readFileSync(join(dir, 'rules.json'), 'utf8'));
} catch (error) {
	problems.push(`can't read contract/rules.json: ${error.message}`);
	stale = true;
}
if (rules !== undefined) {
	const found = rulesProblems(corpus, rules).slice(0, 25);
	problems.push(...found);
	stale ||= found.length > 0;
}
if (stale) {
	problems.push('corpus.json or rules.json is out of date. Run pnpm wp-env start && pnpm parity --update-contract.');
}

for (const name of staleFiles(dir, generated)) {
	const builder = name === 'signing.json' ? 'parity/lib/signing.mjs' : 'parity/lib/payload.mjs';
	problems.push(`contract/${name} is not what ${builder} builds. Run pnpm contract:update.`);
}
problems.push(...exampleProblems(payloadExample()).map((problem) => `payload.json: ${problem}`));

if (problems.length > 0) {
	for (const problem of problems) {
		console.error(`contract: ${problem}`);
	}
	process.exit(1);
}
console.log(
	`contract: up to date (${corpus.sets.length} rule sets, Redirection ${rules.redirection}, signing vectors, payload example)`,
);
