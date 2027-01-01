import { describe, expect, test } from 'vitest';
import { createRandom } from '../lib/random.mjs';

const draws = (random, count, draw) => Array.from({ length: count }, () => draw(random));

describe('createRandom', () => {
	test('a seed always gives the same numbers', () => {
		expect(draws(createRandom(7), 5, (r) => r.next())).toEqual(draws(createRandom(7), 5, (r) => r.next()));
	});

	test('another seed gives other numbers', () => {
		expect(draws(createRandom(7), 5, (r) => r.next())).not.toEqual(draws(createRandom(8), 5, (r) => r.next()));
	});

	test('numbers are from 0 up to 1', () => {
		for (const value of draws(createRandom(1), 1000, (r) => r.next())) {
			expect(value).toBeGreaterThanOrEqual(0);
			expect(value).toBeLessThan(1);
		}
	});

	test('int gives every whole number in its range, both ends included, and no other', () => {
		const values = new Set(draws(createRandom(2), 1000, (r) => r.int(3, 6)));
		expect([...values].sort()).toEqual([3, 4, 5, 6]);
	});

	test('chance is never true at 0 and always at 1', () => {
		const random = createRandom(3);
		expect(draws(random, 100, (r) => r.chance(0))).not.toContain(true);
		expect(draws(random, 100, (r) => r.chance(1))).not.toContain(false);
	});

	test('pick gives items of the list', () => {
		const values = new Set(draws(createRandom(4), 200, (r) => r.pick(['a', 'b', 'c'])));
		expect([...values].sort()).toEqual(['a', 'b', 'c']);
	});

	test('weighted gives keys in proportion to their weights, and never one weighing nothing', () => {
		const counts = { a: 0, b: 0, none: 0, c: 0 };
		for (const key of draws(createRandom(5), 10_000, (r) => r.weighted({ a: 6, b: 3, none: 0, c: 1 }))) {
			counts[key]++;
		}
		expect(counts.none).toBe(0);
		expect(counts.a / 10_000).toBeCloseTo(0.6, 1);
		expect(counts.b / 10_000).toBeCloseTo(0.3, 1);
		expect(counts.c / 10_000).toBeCloseTo(0.1, 1);
	});
});
