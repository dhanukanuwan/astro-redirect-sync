import { describe, expect, test } from 'vitest';
import { compileRules, matchRule } from '../../packages/astro-redirect-sync/src/matcher/index.ts';
import {
	compare,
	completenessProblems,
	environmentProblems,
	expectedEnvironment,
	involvedRules,
	parsePhpOutput,
} from '../lib/compare.mjs';

// Two invented rule sets and three URLs, with Redirection's answers as the PHP side prints them.
const rule = (id, source, target) => ({
	id,
	source,
	key: source,
	target,
	status: 301,
	regex: false,
	ignoreCase: false,
	ignoreTrailing: true,
	query: 'exact',
});

const corpus = {
	sets: [{ rules: [{}] }, { rules: [{}, {}] }],
	urls: ['/old', '/other', '/gone'],
};

function phpOutput() {
	return {
		redirection: '5.10.1',
		php: '8.3.0',
		sets: [
			{ rules: [rule(1, '/old', '/new')], answers: [[1, 301, '/new'], null, null] },
			{
				rules: [rule(2, '/other', '/elsewhere'), rule(3, '/gone', '/')],
				answers: [null, [2, 301, '/elsewhere'], [3, 301, '/']],
			},
		],
	};
}

const matcher = { compileRules, matchRule };

describe('completeness', () => {
	test('output that answers every set, rule and URL has no problems', () => {
		expect(completenessProblems(corpus, phpOutput())).toEqual([]);
	});

	test('output without a list of sets is a problem', () => {
		expect(completenessProblems(corpus, null)).toHaveLength(1);
		expect(completenessProblems(corpus, { sets: 'none' })).toHaveLength(1);
	});

	test('a missing rule set is a problem', () => {
		const php = phpOutput();
		php.sets.pop();
		expect(completenessProblems(corpus, php)).toEqual(['the PHP side answered 1 rule sets; the corpus holds 2']);
	});

	test('an extra rule set is a problem', () => {
		const php = phpOutput();
		php.sets.push(php.sets[0]);
		expect(completenessProblems(corpus, php)).toEqual(['the PHP side answered 3 rule sets; the corpus holds 2']);
	});

	test('fewer answers than URLs is a problem, even if every answer given agrees', () => {
		const php = phpOutput();
		php.sets[1].answers.pop();
		expect(completenessProblems(corpus, php)).toEqual(['set 1: the PHP side answered 2 URLs; the corpus holds 3']);
		expect(compare(corpus, php, matcher).differences).not.toEqual([]);
	});

	test('a set that lost a rule is a problem', () => {
		const php = phpOutput();
		php.sets[1].rules.pop();
		expect(completenessProblems(corpus, php)).toEqual(['set 1: the PHP side resolved 1 rules; the corpus holds 2']);
	});

	test('a set without rules or answers is a problem for each', () => {
		const php = phpOutput();
		php.sets[0] = {};
		expect(completenessProblems(corpus, php)).toHaveLength(2);
	});
});

describe('compare', () => {
	test('the matcher agrees with every answer', () => {
		expect(compare(corpus, phpOutput(), matcher)).toEqual({ compared: 6, differences: [] });
	});

	test('a broken matcher is reported, URL by URL', () => {
		const broken = {
			compileRules,
			matchRule: (index, url) => {
				const match = matchRule(index, url);
				return match && { ...match, status: 302 };
			},
		};
		const { compared, differences } = compare(corpus, phpOutput(), broken);
		expect(compared).toBe(6);
		expect(differences.map((d) => [d.set, d.url, d.ts])).toEqual([
			[0, '/old', [1, 302, '/new']],
			[1, '/other', [2, 302, '/elsewhere']],
			[1, '/gone', [3, 302, '/']],
		]);
	});
});

describe('PHP output', () => {
	test('the JSON between the marker lines is read, whatever is printed around it', () => {
		const raw = 'ℹ Starting\n---WPDOCTOR-PARITY-BEGIN---\n{"sets":[]}\n---WPDOCTOR-PARITY-END---\n✔ Ran\n';
		expect(parsePhpOutput(raw)).toEqual({ sets: [] });
	});

	test('output without the marker lines is null', () => {
		expect(parsePhpOutput('Error: Redirection is not active.')).toBeNull();
		expect(parsePhpOutput('---WPDOCTOR-PARITY-BEGIN---')).toBeNull();
	});
});

describe('expected environment', () => {
	test('nothing is expected when the variables are unset or empty', () => {
		expect(expectedEnvironment({})).toEqual({});
		expect(expectedEnvironment({ PARITY_EXPECT_REDIRECTION: ' ', PARITY_EXPECT_REFACTOR: '' })).toEqual({});
	});

	test.each([
		['true', true],
		['TRUE', true],
		['1', true],
		['false', false],
		['0', false],
	])('PARITY_EXPECT_REFACTOR=%s expects refactor %s', (value, refactor) => {
		expect(expectedEnvironment({ PARITY_EXPECT_REDIRECTION: '5.9.0', PARITY_EXPECT_REFACTOR: value })).toEqual({
			redirection: '5.9.0',
			refactor,
		});
	});

	test('any other PARITY_EXPECT_REFACTOR is refused', () => {
		expect(() => expectedEnvironment({ PARITY_EXPECT_REFACTOR: 'yes' })).toThrow('use true or false');
	});

	test('the release and code tree that were expected have no problems', () => {
		const php = { redirection: '5.10.1', refactor: true };
		expect(environmentProblems(php, { redirection: '5.10.1', refactor: true })).toEqual([]);
		expect(environmentProblems(php, {})).toEqual([]);
	});

	test('another release or code tree is a problem for each', () => {
		expect(
			environmentProblems({ redirection: '5.9.0', refactor: false }, { redirection: '5.10.1', refactor: true }),
		).toEqual([
			'Redirection 5.9.0 answered; expected 5.10.1',
			'the classic code tree answered; expected the refactored code tree',
		]);
		expect(environmentProblems({ redirection: '5.10.1', refactor: true }, { refactor: false })).toEqual([
			'the refactored code tree answered; expected the classic code tree',
		]);
	});

	test('output from before the code tree was reported does not pass as either tree', () => {
		expect(environmentProblems({ redirection: '5.10.1' }, { refactor: false })).toHaveLength(1);
	});
});

describe('rules shown for a difference', () => {
	const many = [1, 2, 3, 4, 5, 6, 7].map((id) => rule(id, `/s${id}`, `/t${id}`));

	test('a small set is shown whole', () => {
		const rules = many.slice(0, 5);
		expect(involvedRules({ rules, php: null, ts: [1, 301, '/t1'] })).toBe(rules);
	});

	test('a large set shows only the rules either side answered with', () => {
		const shown = involvedRules({ rules: many, php: [6, 301, '/t6'], ts: [2, 301, '/t2'] });
		expect(shown.map((r) => r.id)).toEqual([2, 6]);
		expect(involvedRules({ rules: many, php: [3, 301, '/t3'], ts: null }).map((r) => r.id)).toEqual([3]);
	});
});
