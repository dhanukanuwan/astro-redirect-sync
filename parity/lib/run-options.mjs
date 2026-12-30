// Command-line options of parity/run.mjs, and reading a corpus from a file.
import { readFileSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

const QUERY_MODES = ['exact', 'exactorder', 'ignore', 'pass'];

/**
 * The run's options. Paths are resolved against `cwd`.
 *
 * - `--corpus FILE`: compare on the corpus in FILE instead of the built-in one.
 * - `--out DIR`: write the corpus copy, the PHP output and the differences to DIR instead of
 *   parity/out.
 * - `--php-results FILE`: compare against saved PHP output instead of running the PHP side.
 * - `--update-contract`: write contract/ from this run instead of checking it.
 *
 * @param {string[]} argv Arguments after the script name.
 * @param {string} cwd
 * @returns {{ corpus: string | null, out: string | null, phpResults: string | null, updateContract: boolean }}
 */
export function parityOptions(argv, cwd) {
	const { values } = parseArgs({
		args: argv,
		options: {
			corpus: { type: 'string' },
			out: { type: 'string' },
			'php-results': { type: 'string' },
			'update-contract': { type: 'boolean' },
		},
		strict: true,
		allowPositionals: false,
	});
	const path = (value) => (value === undefined ? null : resolve(cwd, value));
	return {
		corpus: path(values.corpus),
		out: path(values.out),
		phpResults: path(values['php-results']),
		updateContract: values['update-contract'] === true,
	};
}

/**
 * A corpus read from a file, checked to have the shape the PHP side reads: rule sets of rules
 * with all four flags, and request URLs. Throws with the first problem found.
 *
 * @param {string} file
 * @returns {{ sets: { rules: object[] }[], urls: string[] }}
 */
export function readCorpus(file) {
	let data;
	try {
		data = JSON.parse(readFileSync(file, 'utf8'));
	} catch (error) {
		throw new Error(`can't read the corpus ${file}: ${error.message}`, { cause: error });
	}

	const fail = (problem) => {
		throw new Error(`the corpus ${file} ${problem}`);
	};

	if (typeof data !== 'object' || data === null || !Array.isArray(data.sets) || !Array.isArray(data.urls)) {
		fail('needs a "sets" list and a "urls" list');
	}
	if (data.sets.length === 0 || data.urls.length === 0) {
		fail('has no rule sets or no URLs');
	}
	data.urls.forEach((url, u) => {
		if (typeof url !== 'string') {
			fail(`has a URL that isn't a string (URL ${u})`);
		}
	});
	data.sets.forEach((set, s) => {
		if (!Array.isArray(set?.rules) || set.rules.length === 0) {
			fail(`has a set without rules (set ${s})`);
		}
		const ids = new Set();
		set.rules.forEach((rule, r) => {
			const problem = ruleProblem(rule);
			if (problem) {
				fail(`has a rule that ${problem} (set ${s}, rule ${r})`);
			}
			if (ids.has(rule.id)) {
				fail(`uses rule ID ${rule.id} twice (set ${s})`);
			}
			ids.add(rule.id);
		});
	});

	return { sets: data.sets.map((set) => ({ rules: set.rules })), urls: data.urls };
}

/** What is wrong with one rule, or null. */
function ruleProblem(rule) {
	if (typeof rule !== 'object' || rule === null) {
		return "isn't an object";
	}
	if (!Number.isInteger(rule.id) || rule.id < 1) {
		return 'has no positive integer ID';
	}
	if (typeof rule.source !== 'string' || typeof rule.target !== 'string') {
		return 'has no source or target string';
	}
	if (!Number.isInteger(rule.code)) {
		return 'has no integer status code';
	}
	const flags = rule.flags;
	if (typeof flags !== 'object' || flags === null) {
		return 'has no flags';
	}
	for (const name of ['flag_regex', 'flag_case', 'flag_trailing']) {
		if (typeof flags[name] !== 'boolean') {
			return `has no true or false ${name}`;
		}
	}
	if (!QUERY_MODES.includes(flags.flag_query)) {
		return `has a flag_query other than ${QUERY_MODES.join(', ')}`;
	}
	return null;
}

/**
 * The path wp-env's container sees for a file in the repository's parity folder, which
 * .wp-env.json maps to wp-content/parity. Null for a file outside that folder.
 *
 * @param {string} file Absolute path.
 * @param {string} parityDir Absolute path of the repository's parity folder.
 * @returns {string | null}
 */
export function wpEnvPath(file, parityDir) {
	const inside = relative(parityDir, file);
	if (inside === '' || inside.startsWith('..') || isAbsolute(inside)) {
		return null;
	}
	return `wp-content/parity/${inside.split(sep).join('/')}`;
}
