// Checks contract/ without WordPress: corpus.json must be what parity/corpus.mjs builds, and
// rules.json must answer that corpus set by set, rule by rule. The parity run checks rules.json
// against Redirection itself, and `pnpm parity --update-contract` rewrites both files.
//
// Usage: pnpm contract:check
// Exit codes: 0 up to date, 1 out of date or unreadable.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCorpus } from './corpus.mjs';
import { corpusContract, rulesProblems, staleFiles } from './lib/contract.mjs';

const dir = fileURLToPath(new URL('../contract/', import.meta.url));
const corpus = buildCorpus();
const problems = [];

if (staleFiles(dir, { 'corpus.json': corpusContract(corpus) }).length > 0) {
	problems.push('contract/corpus.json is not what parity/corpus.mjs builds');
}

let rules;
try {
	rules = JSON.parse(readFileSync(join(dir, 'rules.json'), 'utf8'));
} catch (error) {
	problems.push(`can't read contract/rules.json: ${error.message}`);
}
if (rules !== undefined) {
	problems.push(...rulesProblems(corpus, rules).slice(0, 25));
}

if (problems.length > 0) {
	for (const problem of problems) {
		console.error(`contract: ${problem}`);
	}
	console.error('contract: out of date. Run pnpm wp-env start && pnpm parity --update-contract.');
	process.exit(1);
}
console.log(`contract: up to date (${corpus.sets.length} rule sets, Redirection ${rules.redirection})`);
