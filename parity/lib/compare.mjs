// Compares Redirection's answers (the PHP side's output) with our matcher's, URL by URL.
//
// Before comparing, it checks that the PHP side answered the whole corpus. A PHP run that
// stopped early, or printed fewer sets or answers than it was given, must fail as
// incomplete: comparing only what came back would report "no differences" for a run that
// checked almost nothing.

/**
 * Problems that make the PHP output unusable, as messages. Empty when it answers every rule
 * of every set and every URL in the corpus.
 *
 * @param {{ sets: { rules: unknown[] }[], urls: string[] }} corpus
 * @param {unknown} php Parsed PHP output.
 * @returns {string[]}
 */
export function completenessProblems(corpus, php) {
	if (typeof php !== 'object' || php === null || !Array.isArray(php.sets)) {
		return ['the PHP output has no list of rule sets'];
	}

	const problems = [];
	if (php.sets.length !== corpus.sets.length) {
		problems.push(`the PHP side answered ${php.sets.length} rule sets; the corpus holds ${corpus.sets.length}`);
	}

	php.sets.slice(0, corpus.sets.length).forEach((set, s) => {
		const rules = Array.isArray(set?.rules) ? set.rules.length : 0;
		const answers = Array.isArray(set?.answers) ? set.answers.length : 0;
		if (rules !== corpus.sets[s].rules.length) {
			problems.push(`set ${s}: the PHP side resolved ${rules} rules; the corpus holds ${corpus.sets[s].rules.length}`);
		}
		if (answers !== corpus.urls.length) {
			problems.push(`set ${s}: the PHP side answered ${answers} URLs; the corpus holds ${corpus.urls.length}`);
		}
	});

	return problems;
}

/**
 * Our matcher's answer for every set and URL, next to the PHP side's.
 *
 * @param {{ urls: string[] }} corpus
 * @param {{ sets: { rules: object[], answers: unknown[] }[] }} php Complete PHP output.
 * @param {{ compileRules: Function, matchRule: Function }} matcher
 * @returns {{ compared: number, differences: { set: number, url: string, rules: object[], php: unknown, ts: unknown }[] }}
 */
export function compare(corpus, php, { compileRules, matchRule }) {
	let compared = 0;
	const differences = [];

	php.sets.forEach((set, s) => {
		const index = compileRules(set.rules);
		corpus.urls.forEach((url, u) => {
			const match = matchRule(index, url);
			const ours = match ? [match.ruleId, match.status, match.location] : null;
			const theirs = set.answers[u];
			compared++;
			if (JSON.stringify(ours) !== JSON.stringify(theirs)) {
				differences.push({ set: s, url, rules: set.rules, php: theirs, ts: ours });
			}
		});
	});

	return { compared, differences };
}

/**
 * The JSON between the PHP side's marker lines, parsed, or null when there is none.
 *
 * @param {string} raw Everything the PHP side printed.
 * @returns {unknown}
 */
export function parsePhpOutput(raw) {
	const json = raw.split('---WPDOCTOR-PARITY-BEGIN---')[1]?.split('---WPDOCTOR-PARITY-END---')[0];
	return json ? JSON.parse(json) : null;
}
