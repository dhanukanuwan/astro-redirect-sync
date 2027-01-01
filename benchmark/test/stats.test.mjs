import { describe, expect, test } from 'vitest';
import {
	formatBytes,
	formatCount,
	formatMicroseconds,
	formatMilliseconds,
	percentile,
	summarize,
} from '../lib/stats.mjs';

const oneToHundred = Array.from({ length: 100 }, (_, i) => i + 1);

describe('percentile', () => {
	test('is the nearest rank', () => {
		expect(percentile(oneToHundred, 50)).toBe(50);
		expect(percentile(oneToHundred, 99)).toBe(99);
		expect(percentile(oneToHundred, 100)).toBe(100);
		expect(percentile([1, 2, 3], 50)).toBe(2);
	});

	test('of 0 is the smallest value', () => {
		expect(percentile([4, 5], 0)).toBe(4);
	});

	test('needs a value', () => {
		expect(() => percentile([], 50)).toThrow(RangeError);
	});
});

test('summarize gives p50, p99, the largest value and the mean, in any order of values', () => {
	expect(summarize([...oneToHundred].reverse())).toEqual({ p50: 50, p99: 99, max: 100, mean: 50.5 });
});

describe('formats', () => {
	test('bytes in kB, or MB from 1,000,000', () => {
		expect(formatBytes(29_912)).toBe('29.9 kB');
		expect(formatBytes(999_949)).toBe('999.9 kB');
		expect(formatBytes(1_214_400)).toBe('1.21 MB');
	});

	test('nanoseconds in milliseconds, with two decimals below 1', () => {
		expect(formatMilliseconds(43_000)).toBe('0.04 ms');
		expect(formatMilliseconds(9_123_456)).toBe('9.1 ms');
	});

	test('nanoseconds in microseconds, with two decimals below 10', () => {
		expect(formatMicroseconds(5_574)).toBe('5.57 µs');
		expect(formatMicroseconds(114_912)).toBe('114.9 µs');
	});

	test('counts with commas, rounded', () => {
		expect(formatCount(164_936.4)).toBe('164,936');
	});
});
