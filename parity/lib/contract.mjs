// The contract with the WordPress plugin: test data in contract/ that both repositories check
// against. The plugin repository keeps a copy and fails when it differs from this one.
//
// - corpus.json: the parity corpus, as parity/corpus.mjs builds it.
// - rules.json: the rules Redirection resolves from that corpus, set by set, on the release that
//   .wp-env.json pins. The plugin's rules endpoint must produce the same rules from the same
//   Redirection data, and the matcher compiles exactly these in the parity run.
//
// Both files put one rule per line, so a changed rule shows as a one-line change.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const QUERY_MODES = ['exact', 'exactorder', 'ignore', 'pass'];

/** The fields of a resolved rule, in the order rules.json writes them, with their types. */
const RULE_FIELDS = {
	id: 'integer',
	source: 'string',
	key: 'string',
	target: 'string',
	status: 'integer',
	regex: 'boolean',
	ignoreCase: 'boolean',
	ignoreTrailing: 'boolean',
	query: 'query',
};

/**
 * Writes rule sets (and, for the corpus, URLs) as JSON with one rule and one URL per line.
 *
 * @param {{ redirection?: string, sets: { rules: object[] }[], urls?: string[] }} data
 * @returns {string}
 */
function format({ redirection, sets, urls }) {
	const parts = [];
	if (redirection !== undefined) {
		parts.push(`  "redirection": ${JSON.stringify(redirection)}`);
	}
	const set = ({ rules }) =>
		`    {\n      "rules": [\n${rules.map((rule) => `        ${JSON.stringify(rule)}`).join(',\n')}\n      ]\n    }`;
	parts.push(`  "sets": [\n${sets.map(set).join(',\n')}\n  ]`);
	if (urls !== undefined) {
		parts.push(`  "urls": [\n${urls.map((url) => `    ${JSON.stringify(url)}`).join(',\n')}\n  ]`);
	}
	return `{\n${parts.join(',\n')}\n}\n`;
}

/**
 * contract/corpus.json for a corpus.
 *
 * @param {{ sets: { rules: object[] }[], urls: string[] }} corpus
 * @returns {string}
 */
export function corpusContract(corpus) {
	return format({ sets: corpus.sets, urls: corpus.urls });
}

/**
 * One rule as the PHP side resolved it, with its fields in a fixed order. Throws when a field is
 * missing, has the wrong type, or is one the contract doesn't know: the plugin is held to every
 * field, so none may come or go unnoticed.
 *
 * @param {unknown} rule
 * @param {string} where Where the rule is, for the error message.
 * @returns {Record<string, unknown>}
 */
export function resolvedRule(rule, where) {
	if (typeof rule !== 'object' || rule === null || Array.isArray(rule)) {
		throw new Error(`${where} isn't an object`);
	}
	const extra = Object.keys(rule).filter((name) => !(name in RULE_FIELDS));
	if (extra.length > 0) {
		throw new Error(`${where} has fields the contract doesn't know: ${extra.join(', ')}`);
	}
	const ordered = {};
	for (const [name, type] of Object.entries(RULE_FIELDS)) {
		const value = rule[name];
		const ok =
			type === 'integer'
				? Number.isInteger(value)
				: type === 'query'
					? QUERY_MODES.includes(value)
					: typeof value === type;
		if (!ok) {
			throw new Error(`${where} has no valid "${name}" (got ${JSON.stringify(value)})`);
		}
		ordered[name] = value;
	}
	return ordered;
}

/**
 * contract/rules.json from the PHP side's output: the release that answered, and the rules it
 * resolved for each set.
 *
 * @param {{ redirection: string, sets: { rules: unknown[] }[] }} php Complete PHP output.
 * @returns {string}
 */
export function rulesContract(php) {
	const sets = php.sets.map((set, s) => ({
		rules: set.rules.map((rule, r) => resolvedRule(rule, `set ${s}, rule ${r}`)),
	}));
	return format({ redirection: php.redirection, sets });
}

/**
 * Problems when rules.json doesn't answer the corpus: another number of sets, or a set whose
 * rule IDs differ from the corpus's. Empty when every set lines up.
 *
 * @param {{ sets: { rules: { id: number }[] }[] }} corpus
 * @param {unknown} rules Parsed rules.json.
 * @returns {string[]}
 */
export function rulesProblems(corpus, rules) {
	if (
		typeof rules !== 'object' ||
		rules === null ||
		typeof rules.redirection !== 'string' ||
		!Array.isArray(rules.sets)
	) {
		return ['rules.json needs a "redirection" release and a "sets" list'];
	}
	const problems = [];
	if (rules.sets.length !== corpus.sets.length) {
		problems.push(`rules.json has ${rules.sets.length} rule sets; the corpus holds ${corpus.sets.length}`);
	}
	rules.sets.slice(0, corpus.sets.length).forEach((set, s) => {
		const ours = Array.isArray(set?.rules) ? set.rules.map((rule) => rule?.id) : [];
		const theirs = corpus.sets[s].rules.map((rule) => rule.id);
		if (JSON.stringify(ours) !== JSON.stringify(theirs)) {
			problems.push(`set ${s}: rules.json has rules ${JSON.stringify(ours)}; the corpus has ${JSON.stringify(theirs)}`);
		}
		(Array.isArray(set?.rules) ? set.rules : []).forEach((rule, r) => {
			try {
				resolvedRule(rule, `set ${s}, rule ${r}`);
			} catch (error) {
				problems.push(`rules.json: ${error.message}`);
			}
		});
	});
	return problems;
}

/**
 * The files in `dir` whose content differs from `wanted`, or that are missing.
 *
 * @param {string} dir
 * @param {Record<string, string>} wanted File name to content.
 * @returns {string[]}
 */
export function staleFiles(dir, wanted) {
	return Object.entries(wanted)
		.filter(([name, content]) => {
			const file = join(dir, name);
			return !existsSync(file) || readFileSync(file, 'utf8') !== content;
		})
		.map(([name]) => name);
}

/**
 * Writes `wanted` into `dir` and returns the names of the files that changed.
 *
 * @param {string} dir
 * @param {Record<string, string>} wanted File name to content.
 * @returns {string[]}
 */
export function writeContract(dir, wanted) {
	const changed = staleFiles(dir, wanted);
	for (const name of changed) {
		writeFileSync(join(dir, name), wanted[name]);
	}
	return changed;
}
