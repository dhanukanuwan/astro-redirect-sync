import { describe, expect, test } from 'vitest';
import { compileRules, matchRule } from '../../packages/astro-redirect-sync/src/matcher/index.ts';
import { classifyDifferences, compareVersions, knownDifferencesFor } from '../lib/known-differences.mjs';

describe('versions', () => {
	test.each([
		['5.9.0', '5.10.0', -1],
		['5.10.0', '5.10.0', 0],
		['5.10', '5.10.0', 0],
		['5.10.0', '5.10', 0],
		['5.10.1', '5.10.0', 1],
		['6.0', '5.10.0', 1],
	])('%s against %s is %i', (a, b, expected) => {
		expect(compareVersions(a, b)).toBe(expected);
	});

	test('releases before 5.10.0 have the relative-target guard difference', () => {
		expect(knownDifferencesFor('5.9.0').map(({ id }) => id)).toEqual(['relative-target-guard']);
	});

	test('the current release has no known differences', () => {
		expect(knownDifferencesFor('5.10.0')).toEqual([]);
		expect(knownDifferencesFor('5.10.1')).toEqual([]);
	});

	test('a version that is not a release number counts as current', () => {
		expect(knownDifferencesFor('unknown')).toEqual([]);
		expect(knownDifferencesFor('5.11-beta')).toEqual([]);
	});
});

describe('the relative-target guard', () => {
	// The matcher's own answer for a regex rule with a target of "/$1": the guard keeps it on
	// this site. Redirection before 5.10.0 answers with the slashes it got.
	const rules = [
		{
			id: 7,
			source: '^/go(.*)$',
			key: 'regex',
			target: '/$1',
			status: 301,
			regex: true,
			ignoreCase: false,
			ignoreTrailing: true,
			query: 'exact',
		},
	];
	const ours = (url) => {
		const match = matchRule(compileRules(rules), url);
		return match && [match.ruleId, match.status, match.location];
	};

	test.each([
		['/go//other.example/path', '///other.example/path'],
		['/go/fine', '//fine'],
	])('%s: the old answer %s is known on 5.9.0', (url, old) => {
		const difference = { url, php: [7, 301, old], ts: ours(url) };
		expect(difference.ts).toEqual([7, 301, old.replace(/^\/+/, '/')]);
		expect(classifyDifferences([difference], '5.9.0')).toEqual({
			known: { 'relative-target-guard': 1 },
			unknown: [],
			missing: [],
		});
	});

	test('the same difference on the current release is not known', () => {
		const difference = { url: '/go/fine', php: [7, 301, '//fine'], ts: ours('/go/fine') };
		expect(classifyDifferences([difference], '5.10.1')).toEqual({ known: {}, unknown: [difference], missing: [] });
	});

	test.each([
		['another rule answered', [8, 301, '//fine'], [7, 301, '/fine']],
		['another status', [7, 302, '//fine'], [7, 301, '/fine']],
		['no redirect from Redirection', null, [7, 301, '/fine']],
		['no redirect from the matcher', [7, 301, '//fine'], null],
		['the old answer has one slash', [7, 301, '/fine/'], [7, 301, '/fine']],
		['the matcher kept two slashes', [7, 301, '///fine'], [7, 301, '//fine']],
		['the paths differ after the slashes', [7, 301, '//fine'], [7, 301, '/other']],
	])('not this difference when %s', (_, php, ts) => {
		const difference = { url: '/go/fine', php, ts };
		const result = classifyDifferences([difference], '5.9.0');
		expect(result.unknown).toEqual([difference]);
	});

	test('a release that should show it but does not is reported', () => {
		expect(classifyDifferences([], '5.9.0')).toEqual({
			known: { 'relative-target-guard': 0 },
			unknown: [],
			missing: ['relative-target-guard'],
		});
	});
});
