// Known differences between older Redirection releases and the current one.
//
// The matcher follows the current release. The parity CI job also runs an older release, and
// where that release answers differently on purpose (Redirection fixed something since), the
// difference is listed here: recognised by what it is, not by its position in the corpus, and
// limited to the releases that have it. Any other difference still fails the run.
//
// Each known difference must also show up on the releases it applies to. If it doesn't, the
// corpus has lost the case that shows it, or the release behaves differently than recorded.

/** @typedef {[number, number, string] | null} Answer Rule ID, status code and location. */

export const KNOWN_DIFFERENCES = [
	{
		id: 'relative-target-guard',
		// Releases before this one lack it.
		fixedIn: '5.10.0',
		description:
			'Before 5.10.0, a regex target that starts with one slash, such as "/$1", can become "//host/…", a link to another site. 5.10.0 collapses the leading slashes, and the matcher does too.',
		/**
		 * @param {Answer} php
		 * @param {Answer} ts
		 */
		matches(php, ts) {
			if (php === null || ts === null || php[0] !== ts[0] || php[1] !== ts[1]) {
				return false;
			}
			const [, , theirs] = php;
			const [, , ours] = ts;
			return theirs.startsWith('//') && !ours.startsWith('//') && theirs.replace(/^\/+/, '/') === ours;
		},
	},
];

/**
 * -1, 0 or 1 as release `a` is older than, the same as, or newer than `b`.
 *
 * @param {string} a
 * @param {string} b
 */
export function compareVersions(a, b) {
	const left = a.split('.').map(Number);
	const right = b.split('.').map(Number);
	for (let i = 0; i < Math.max(left.length, right.length); i++) {
		const diff = (left[i] ?? 0) - (right[i] ?? 0);
		if (diff !== 0) {
			return Math.sign(diff);
		}
	}
	return 0;
}

/**
 * The known differences that apply to a Redirection release. None for a version that isn't a
 * plain release number, which is treated as current.
 *
 * @param {string} version
 */
export function knownDifferencesFor(version) {
	if (!/^\d+(\.\d+)*$/.test(version)) {
		return [];
	}
	return KNOWN_DIFFERENCES.filter((known) => compareVersions(version, known.fixedIn) < 0);
}

/**
 * Sorts differences into known ones, by ID, and unknown ones, and lists the known differences
 * that apply to this release but didn't show up.
 *
 * @template {{ php: Answer, ts: Answer }} D
 * @param {D[]} differences
 * @param {string} version The Redirection release that answered.
 * @returns {{ known: Record<string, number>, unknown: D[], missing: string[] }}
 */
export function classifyDifferences(differences, version) {
	const applicable = knownDifferencesFor(version);
	const known = Object.fromEntries(applicable.map(({ id }) => [id, 0]));
	const unknown = [];

	for (const difference of differences) {
		const match = applicable.find((candidate) => candidate.matches(difference.php, difference.ts));
		if (match) {
			known[match.id]++;
		} else {
			unknown.push(difference);
		}
	}

	return {
		known,
		unknown,
		missing: Object.keys(known).filter((id) => known[id] === 0),
	};
}
