import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { parityOptions, readCorpus, wpEnvPath } from '../lib/run-options.mjs';

const dir = mkdtempSync(join(tmpdir(), 'parity-options-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let files = 0;
/** Writes a corpus file with the given content and returns its path. */
function corpusFile(content) {
	const file = join(dir, `corpus-${files++}.json`);
	writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
	return file;
}

const flags = { flag_regex: false, flag_case: true, flag_trailing: true, flag_query: 'exact' };
const rule = (id, overrides = {}) => ({
	id,
	source: `/old-${id}`,
	target: `/new-${id}`,
	code: 301,
	flags,
	...overrides,
});
const valid = () => ({ sets: [{ rules: [rule(1), rule(2)] }], urls: ['/old-1', '/old-2/', '/elsewhere'] });

describe('options', () => {
	test('no options use the built-in corpus and parity/out', () => {
		expect(parityOptions([], '/work')).toEqual({ corpus: null, out: null, phpResults: null, updateContract: false });
	});

	test('paths are resolved against the directory the command ran in', () => {
		expect(parityOptions(['--corpus', 'c.json', '--out', '/tmp/o', '--php-results=r.txt'], '/work')).toEqual({
			corpus: '/work/c.json',
			out: '/tmp/o',
			phpResults: '/work/r.txt',
			updateContract: false,
		});
	});

	test('--update-contract writes contract/ instead of checking it', () => {
		expect(parityOptions(['--update-contract'], '/work').updateContract).toBe(true);
		expect(() => parityOptions(['--update-contract=yes'], '/work')).toThrow();
	});

	test('an unknown option or a stray argument is refused', () => {
		expect(() => parityOptions(['--corpora', 'c.json'], '/work')).toThrow();
		expect(() => parityOptions(['c.json'], '/work')).toThrow();
		expect(() => parityOptions(['--corpus'], '/work')).toThrow();
	});
});

describe('corpus file', () => {
	test('a corpus with the built-in shape is read as it is', () => {
		expect(readCorpus(corpusFile(valid()))).toEqual(valid());
	});

	test('extra fields on a set are dropped', () => {
		const corpus = valid();
		corpus.sets[0].note = 'ignored';
		expect(readCorpus(corpusFile(corpus)).sets[0]).toEqual({ rules: valid().sets[0].rules });
	});

	test('a missing file or broken JSON is refused', () => {
		expect(() => readCorpus(join(dir, 'missing.json'))).toThrow(/can't read the corpus/);
		expect(() => readCorpus(corpusFile('{"sets": ['))).toThrow(/can't read the corpus/);
	});

	test.each([
		['not an object', 'null', /needs a "sets" list/],
		['no URL list', { sets: valid().sets }, /needs a "sets" list/],
		['no sets', { sets: [], urls: ['/'] }, /no rule sets or no URLs/],
		['no URLs', { sets: valid().sets, urls: [] }, /no rule sets or no URLs/],
		['a URL that is not a string', { ...valid(), urls: ['/', 7] }, /URL 1/],
		['a set without rules', { ...valid(), sets: [{ rules: [] }] }, /set without rules \(set 0\)/],
		['a set that is not an object', { ...valid(), sets: [null] }, /set without rules/],
	])('a corpus with %s is refused', (_name, content, message) => {
		expect(() => readCorpus(corpusFile(content))).toThrow(message);
	});

	test.each([
		['is not an object', 'rule'],
		['has no positive integer ID', rule(0)],
		['has no positive integer ID', rule('1')],
		['has no source or target string', rule(1, { source: null })],
		['has no source or target string', rule(1, { target: 4 })],
		['has no integer status code', rule(1, { code: '301' })],
		['has no flags', rule(1, { flags: null })],
		['has no true or false flag_regex', rule(1, { flags: { ...flags, flag_regex: 0 } })],
		['has no true or false flag_trailing', rule(1, { flags: { ...flags, flag_trailing: undefined } })],
		['has a flag_query other than', rule(1, { flags: { ...flags, flag_query: 'IGNORE' } })],
	])('a rule that %s is refused', (problem, bad) => {
		const corpus = { ...valid(), sets: [{ rules: [rule(1), bad] }] };
		const expected = problem === 'is not an object' ? "isn't an object" : problem;
		expect(() => readCorpus(corpusFile(corpus))).toThrow(`${expected}`);
		expect(() => readCorpus(corpusFile(corpus))).toThrow('(set 0, rule 1)');
	});

	test('a rule ID used twice in one set is refused; across sets it is fine', () => {
		expect(() => readCorpus(corpusFile({ ...valid(), sets: [{ rules: [rule(1), rule(1)] }] }))).toThrow(
			'uses rule ID 1 twice (set 0)',
		);
		expect(
			readCorpus(corpusFile({ ...valid(), sets: [{ rules: [rule(1)] }, { rules: [rule(1)] }] })).sets,
		).toHaveLength(2);
	});
});

describe('wp-env paths', () => {
	const parityDir = '/repo/parity';

	test('a file in the parity folder is seen under wp-content/parity', () => {
		expect(wpEnvPath('/repo/parity/out/corpus.json', parityDir)).toBe('wp-content/parity/out/corpus.json');
	});

	test('a file outside the parity folder is not seen', () => {
		expect(wpEnvPath('/scratch/corpus.json', parityDir)).toBeNull();
		expect(wpEnvPath('/repo/parity-other/corpus.json', parityDir)).toBeNull();
		expect(wpEnvPath('/repo/parity', parityDir)).toBeNull();
	});
});
