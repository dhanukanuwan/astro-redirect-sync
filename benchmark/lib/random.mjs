/**
 * A seeded random number generator, so that a seed always gives the same rule set and requests,
 * on every machine and Node version.
 */

/**
 * Mulberry32: small, fast and good enough to vary invented data. Not for anything secret.
 *
 * @param {number} seed A whole number.
 */
export function createRandom(seed) {
	let state = seed >>> 0;

	/** A number from 0 up to, but not including, 1. */
	function next() {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	}

	/** A whole number from `min` to `max`, both included. */
	function int(min, max) {
		return min + Math.floor(next() * (max - min + 1));
	}

	/** True with the given probability. */
	function chance(probability) {
		return next() < probability;
	}

	/** One item of a list. */
	function pick(items) {
		return items[Math.floor(next() * items.length)];
	}

	/**
	 * One key of a weighted table, such as `{ a: 3, b: 1 }`, in proportion to its weight.
	 *
	 * @template {string} K
	 * @param {Record<K, number>} weights
	 * @returns {K}
	 */
	function weighted(weights) {
		const entries = Object.entries(weights);
		const total = entries.reduce((sum, [, weight]) => sum + weight, 0);
		let point = next() * total;
		// The last key takes what is left, so rounding never leaves a point unassigned.
		const last = entries.pop();
		for (const [key, weight] of entries) {
			if (point < weight) {
				return key;
			}
			point -= weight;
		}
		return last[0];
	}

	return { next, int, chance, pick, weighted };
}
