/**
 * Percentiles of timings, and the units the benchmark reports them in.
 */

/**
 * The nearest-rank percentile: the smallest value that at least `p` percent of the values are
 * less than or equal to.
 *
 * @param {number[]} sorted Values in ascending order; at least one.
 * @param {number} p From 0 to 100.
 */
export function percentile(sorted, p) {
	if (sorted.length === 0) {
		throw new RangeError('A percentile needs at least one value.');
	}
	const rank = Math.ceil((p / 100) * sorted.length);
	return sorted[Math.max(rank, 1) - 1];
}

/** p50, p99, the largest value and the mean of some values. */
export function summarize(values) {
	const sorted = [...values].sort((a, b) => a - b);
	const sum = sorted.reduce((total, value) => total + value, 0);
	return {
		p50: percentile(sorted, 50),
		p99: percentile(sorted, 99),
		max: sorted[sorted.length - 1],
		mean: sum / sorted.length,
	};
}

/** Bytes in kB or MB (1,000 and 1,000,000 bytes), as browsers' developer tools show sizes. */
export function formatBytes(bytes) {
	return bytes < 1e6 ? `${(bytes / 1e3).toFixed(1)} kB` : `${(bytes / 1e6).toFixed(2)} MB`;
}

/** Nanoseconds in milliseconds, with two decimals below 1 ms. */
export function formatMilliseconds(nanoseconds) {
	const milli = nanoseconds / 1e6;
	return `${milli.toFixed(milli < 1 ? 2 : 1)} ms`;
}

/** Nanoseconds in microseconds. */
export function formatMicroseconds(nanoseconds) {
	const micro = nanoseconds / 1000;
	return `${micro.toFixed(micro < 10 ? 2 : 1)} µs`;
}

/** A count with thousands separators, the same on every machine. */
export function formatCount(count) {
	return Math.round(count).toLocaleString('en-US');
}
