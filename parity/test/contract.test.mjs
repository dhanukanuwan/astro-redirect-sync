import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import {
	corpusContract,
	resolvedRule,
	rulesContract,
	rulesProblems,
	staleFiles,
	writeContract,
} from '../lib/contract.mjs';

const dir = mkdtempSync(join(tmpdir(), 'parity-contract-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const flags = { flag_regex: false, flag_case: true, flag_trailing: true, flag_query: 'exact' };
const corpusRule = (id) => ({ id, source: `/old-${id}`, target: `/new-${id}`, code: 301, flags });
const corpus = {
	sets: [{ rules: [corpusRule(1), corpusRule(2)] }, { rules: [corpusRule(3)] }],
	urls: ['/old-1', '/x'],
};

// Resolved rules as the PHP side prints them; its field order is not the contract's.
const resolved = (id) => ({
	query: 'exact',
	ignoreTrailing: true,
	ignoreCase: false,
	regex: false,
	status: 301,
	target: `/new-${id}`,
	key: `/old-${id}`,
	source: `/old-${id}`,
	id,
});
const php = { redirection: '5.10.1', sets: [{ rules: [resolved(1), resolved(2)] }, { rules: [resolved(3)] }] };

describe('corpus.json', () => {
	test('is the corpus as JSON, one rule and one URL per line', () => {
		const text = corpusContract(corpus);
		expect(JSON.parse(text)).toEqual(corpus);
		expect(text.endsWith('}\n')).toBe(true);
		const lines = text.split('\n');
		expect(lines).toContain(`        ${JSON.stringify(corpusRule(2))}`);
		expect(lines).toContain('    "/x"');
	});
});

describe('rules.json', () => {
	test('holds the release and the resolved rules, fields in the contract order', () => {
		const text = rulesContract(php);
		const data = JSON.parse(text);
		expect(data.redirection).toBe('5.10.1');
		expect(data.sets).toHaveLength(2);
		expect(Object.keys(data.sets[0].rules[0])).toEqual([
			'id',
			'source',
			'key',
			'target',
			'status',
			'regex',
			'ignoreCase',
			'ignoreTrailing',
			'query',
		]);
		expect(data).not.toHaveProperty('urls');
		expect(text.split('\n').filter((line) => line.startsWith('        {"id":'))).toHaveLength(3);
	});

	test('refuses a rule with a field missing, of the wrong type, or unknown', () => {
		expect(() => rulesContract({ ...php, sets: [{ rules: [{ ...resolved(1), key: undefined }] }] })).toThrow(
			'set 0, rule 0 has no valid "key"',
		);
		expect(() => resolvedRule({ ...resolved(1), status: '301' }, 'r')).toThrow('r has no valid "status"');
		expect(() => resolvedRule({ ...resolved(1), id: 1.5 }, 'r')).toThrow('"id"');
		expect(() => resolvedRule({ ...resolved(1), query: 'sometimes' }, 'r')).toThrow('"query"');
		expect(() => resolvedRule({ ...resolved(1), regex: 0 }, 'r')).toThrow('"regex"');
		expect(() => resolvedRule({ ...resolved(1), group: 1 }, 'r')).toThrow("fields the contract doesn't know: group");
		expect(() => resolvedRule(null, 'r')).toThrow("r isn't an object");
		expect(() => resolvedRule([], 'r')).toThrow("r isn't an object");
	});
});

describe('rules.json against the corpus', () => {
	const parsed = () => JSON.parse(rulesContract(php));

	test('no problems when every set has the corpus rules, valid', () => {
		expect(rulesProblems(corpus, parsed())).toEqual([]);
	});

	test('needs a release and a list of sets', () => {
		expect(rulesProblems(corpus, null)).toHaveLength(1);
		expect(rulesProblems(corpus, { sets: [] })).toHaveLength(1);
		expect(rulesProblems(corpus, { redirection: '5.10.1' })).toHaveLength(1);
	});

	test('another number of sets', () => {
		const rules = parsed();
		rules.sets.pop();
		expect(rulesProblems(corpus, rules)).toEqual(['rules.json has 1 rule sets; the corpus holds 2']);
	});

	test('a set with other rules, or none', () => {
		const rules = parsed();
		rules.sets[0].rules.reverse();
		rules.sets[1] = {};
		expect(rulesProblems(corpus, rules)).toEqual([
			'set 0: rules.json has rules [2,1]; the corpus has [1,2]',
			'set 1: rules.json has rules []; the corpus has [3]',
		]);
	});

	test('a rule without a valid field', () => {
		const rules = parsed();
		delete rules.sets[1].rules[0].target;
		expect(rulesProblems(corpus, rules)).toEqual(['rules.json: set 1, rule 0 has no valid "target" (got undefined)']);
	});
});

describe('files', () => {
	test('missing and changed files are stale; writing fixes them and reports only those', () => {
		const wanted = { 'corpus.json': corpusContract(corpus), 'rules.json': rulesContract(php) };
		expect(staleFiles(dir, wanted)).toEqual(['corpus.json', 'rules.json']);

		expect(writeContract(dir, wanted)).toEqual(['corpus.json', 'rules.json']);
		expect(staleFiles(dir, wanted)).toEqual([]);
		expect(readFileSync(join(dir, 'rules.json'), 'utf8')).toBe(wanted['rules.json']);

		writeFileSync(join(dir, 'rules.json'), '{}\n');
		expect(staleFiles(dir, wanted)).toEqual(['rules.json']);
		expect(writeContract(dir, wanted)).toEqual(['rules.json']);
		expect(writeContract(dir, wanted)).toEqual([]);
	});
});
