import { describe, expect, test } from 'vitest';
import {
	SKIP_REASONS,
	exampleProblems,
	payloadContract,
	payloadExample,
	payloadProblems,
	rulesVersion,
} from '../lib/payload.mjs';

const rule = (changes = {}) => ({
	id: 1,
	source: '/old',
	key: '/old',
	target: '/new',
	status: 301,
	regex: false,
	ignoreCase: false,
	ignoreTrailing: false,
	query: 'exact',
	...changes,
});

const payload = (changes = {}) => {
	const rules = changes.rules ?? [rule()];
	return {
		schema: 1,
		version: rulesVersion(rules),
		generatedAt: '2027-01-01T00:00:00Z',
		rules,
		skipped: { total: 0, byReason: { condition: 0, action: 0, code: 0, 'empty-target': 0 } },
		...changes,
	};
};

describe('rulesVersion', () => {
	test("is the SHA-256 of the rules' JSON, as shasum computes it", () => {
		// printf '%s' '[]' | shasum -a 256
		expect(rulesVersion([])).toBe('4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945');
		// printf '%s' '[{"id":1,"source":"/a/é","key":"/a/é","target":"/b","status":301,"regex":false,"ignoreCase":false,"ignoreTrailing":false,"query":"exact"}]' | shasum -a 256
		expect(rulesVersion([rule({ source: '/a/é', key: '/a/é', target: '/b' })])).toBe(
			'15e9f925f8a32097c9e6bb5703e20e5d0b854d9c1c93076d8da43e8867d68826',
		);
	});

	test('changes when any rule changes', () => {
		expect(rulesVersion([rule()])).not.toBe(rulesVersion([rule({ status: 302 })]));
	});
});

describe('payloadProblems', () => {
	test('none for a valid payload', () => {
		expect(payloadProblems(payload())).toEqual([]);
		expect(payloadProblems(payload({ rules: [] }))).toEqual([]);
	});

	test('the payload must be an object with exactly the five fields, in order', () => {
		expect(payloadProblems(null)).toEqual(['the payload is not an object']);
		expect(payloadProblems([])).toEqual(['the payload is not an object']);
		expect(payloadProblems({ ...payload(), extra: true })[0]).toMatch(/fields are .*extra/);
		const { schema, ...rest } = payload();
		expect(payloadProblems({ ...rest, schema })[0]).toMatch(/fields are version/);
	});

	test('schema 1 only', () => {
		expect(payloadProblems(payload({ schema: 2 }))).toEqual(['schema is 2; expected 1']);
	});

	test('generatedAt in UTC, to the second', () => {
		expect(payloadProblems(payload({ generatedAt: '2027-01-01T00:00:00+00:00' }))[0]).toMatch(/generatedAt/);
		expect(payloadProblems(payload({ generatedAt: 1798761600 }))[0]).toMatch(/generatedAt/);
	});

	test('the version must be that of the rules', () => {
		expect(payloadProblems(payload({ version: rulesVersion([]) }))[0]).toMatch(/version .* is not the SHA-256/);
	});

	test('rules must be a list of valid rules with redirect statuses', () => {
		expect(payloadProblems(payload({ rules: 'none', version: rulesVersion([]) }))).toEqual(['rules is not a list']);
		expect(payloadProblems(payload({ rules: [rule({ status: 200 })] }))).toEqual([
			'rule 0 has status 200, which is not a redirect',
		]);
		expect(payloadProblems(payload({ rules: [rule({ status: 400 })] }))[0]).toMatch(/not a redirect/);
		expect(payloadProblems(payload({ rules: [rule({ query: 'all' })] }))).toEqual([
			'rule 0 has no valid "query" (got "all")',
		]);
	});

	test('skipped lists every reason, in order, with whole counts that add up to the total', () => {
		const skipped = (byReason, total) => payload({ skipped: { total, byReason } });
		const zero = Object.fromEntries(SKIP_REASONS.map((reason) => [reason, 0]));

		expect(payloadProblems(skipped({ ...zero, action: 2, code: 1 }, 3))).toEqual([]);
		expect(payloadProblems(skipped({ ...zero, action: 2 }, 3))).toEqual([
			'skipped.total 3 is not the sum of skipped.byReason',
		]);
		expect(payloadProblems(skipped({ ...zero, code: 0.5 }, 0.5))).toEqual([
			'skipped.byReason has a count that is not a whole number',
		]);
		const { condition, ...missing } = zero;
		expect(payloadProblems(skipped(missing, 0))[0]).toMatch(/must list condition, action, code, empty-target/);
		expect(payloadProblems(skipped({ action: 0, condition, code: 0, 'empty-target': 0 }, 0))[0]).toMatch(
			/in that order/,
		);
		expect(payloadProblems(payload({ skipped: null }))[0]).toMatch(/skipped.byReason/);
	});
});

describe('the example', () => {
	test('accounts for every enabled row, in Redirection order, and is a valid payload', () => {
		expect(exampleProblems(payloadExample())).toEqual([]);
	});

	test('has one row skipped for each reason, and a disabled row neither served nor counted', () => {
		const { redirection, payload: answer } = payloadExample();
		expect(answer.skipped).toEqual({
			total: 4,
			byReason: { condition: 1, action: 1, code: 1, 'empty-target': 1 },
		});
		const disabled = redirection.items.filter((row) => row.status === 'disabled').map((row) => row.id);
		expect(disabled).toEqual([7]);
		expect(answer.rules.map((entry) => entry.id)).not.toContain(7);
	});

	test('rules out of order, or rows not accounted for, are problems', () => {
		const example = payloadExample();
		const swapped = [...example.payload.rules].reverse();
		expect(
			exampleProblems({
				...example,
				payload: { ...example.payload, rules: swapped, version: rulesVersion(swapped) },
			}),
		).toEqual([expect.stringMatching(/^the rules are \[13,12,5,4,3,2,1,6\]/)]);

		const fewer = example.payload.rules.slice(1);
		expect(
			exampleProblems({ ...example, payload: { ...example.payload, rules: fewer, version: rulesVersion(fewer) } }),
		).toEqual(['12 enabled rows, but 7 rules and 4 skipped']);
	});

	test('payload.json is the example, one row and one rule per line', () => {
		const text = payloadContract();
		expect(JSON.parse(text)).toEqual(payloadExample());
		const { redirection, payload: answer } = payloadExample();
		const lines = text.split('\n');
		for (const entry of [...redirection.items, ...answer.rules]) {
			expect(lines).toContain(
				`      ${JSON.stringify(entry)}${entry === answer.rules.at(-1) || entry === redirection.items.at(-1) ? '' : ','}`,
			);
		}
		expect(text.endsWith('}\n')).toBe(true);
	});
});
