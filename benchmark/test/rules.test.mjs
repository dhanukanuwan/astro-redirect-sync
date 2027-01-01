import { describe, expect, test } from 'vitest';
import { compileRules, matchRule } from '../../packages/astro-redirect-sync/src/matcher/index.ts';
import { lookupKey } from '../../packages/astro-redirect-sync/src/matcher/path.ts';
import { rulesPayload as checkPayload } from '../../packages/astro-redirect-sync/src/wordpress.ts';
import {
	REQUEST_MIX,
	RULE_MIX,
	generateRequests,
	generateRules,
	pathKey,
	rulesPayload,
	wireJson,
} from '../lib/rules.mjs';

const ruleSet = generateRules(2000, 1);
const requests = generateRequests(ruleSet, 5000, 2);

const share = (items, predicate) => items.filter(predicate).length / items.length;

test('pathKey is the path in lower case, without a trailing slash, and / for the home page', () => {
	expect(pathKey('/Blog/Annual-Report/')).toBe('/blog/annual-report');
	expect(pathKey('/')).toBe('/');
});

describe('generateRules', () => {
	test('a seed always gives the same rules', () => {
		expect(generateRules(50, 9).rules).toEqual(generateRules(50, 9).rules);
		expect(generateRules(50, 9).rules).not.toEqual(generateRules(50, 10).rules);
	});

	test('gives the rules asked for, with IDs from 1 in order', () => {
		expect(ruleSet.rules.map((rule) => rule.id)).toEqual(Array.from({ length: 2000 }, (_, i) => i + 1));
	});

	test('mixes the kinds of rule as RULE_MIX says', () => {
		const { rules } = ruleSet;
		expect(share(rules, (rule) => rule.regex) * 100).toBeCloseTo(RULE_MIX.regex, -0.5);
		expect(
			share(rules, (rule) => !rule.regex && (rule.source.includes('?') || rule.query !== 'exact')) * 100,
		).toBeCloseTo(RULE_MIX.query, -0.5);
	});

	test('uses every query mode and several statuses', () => {
		expect(new Set(ruleSet.rules.map((rule) => rule.query))).toEqual(
			new Set(['exact', 'exactorder', 'ignore', 'pass']),
		);
		expect(new Set(ruleSet.rules.map((rule) => rule.status))).toEqual(new Set([301, 302, 307, 308]));
	});

	test('files each rule under the key Redirection would', () => {
		for (const rule of ruleSet.rules) {
			const [path, query] = rule.source.split('?');
			const expected = rule.regex
				? 'regex'
				: rule.query === 'exactorder'
					? `${lookupKey(path)}?${query}`
					: lookupKey(path);
			expect(rule.key, rule.source).toBe(expected);
		}
	});

	test('gives no two rules the same path', () => {
		const paths = ruleSet.rules.filter((rule) => !rule.regex).map((rule) => pathKey(rule.source.split('?')[0]));
		expect(new Set(paths).size).toBe(paths.length);
	});

	test('makes rules that compile, every regex included', () => {
		const warnings = [];
		compileRules(ruleSet.rules, { onWarning: (message) => warnings.push(message) });
		expect(warnings).toEqual([]);
	});
});

describe('generateRequests', () => {
	test('a seed always gives the same requests', () => {
		expect(generateRequests(ruleSet, 100, 3)).toEqual(generateRequests(ruleSet, 100, 3));
	});

	test('mixes the kinds of request as REQUEST_MIX says', () => {
		for (const [kind, percent] of Object.entries(REQUEST_MIX)) {
			expect(share(requests, (request) => request.kind === kind) * 100, kind).toBeCloseTo(percent, -0.5);
		}
	});

	test('every request gets the rule it was made for, or none', () => {
		const index = compileRules(ruleSet.rules);
		const wrong = requests.filter((request) => (matchRule(index, request.url)?.ruleId ?? null) !== request.ruleId);
		expect(wrong).toEqual([]);
	});

	test('includes misses with a query string, and the home page', () => {
		const misses = requests.filter((request) => request.kind === 'miss').map((request) => request.url);
		expect(misses).toContain('/');
		expect(misses.some((url) => url.includes('?utm_source='))).toBe(true);
	});

	test('asks for pages instead when the rule set has no rule of a kind', () => {
		const small = generateRules(3, 1);
		const kinds = new Set(generateRequests(small, 200, 1).map((request) => request.kind));
		expect(kinds.has('miss')).toBe(true);
		expect(kinds.has('regex')).toBe(small.rules.some((rule) => rule.regex));
	});
});

describe('the payload', () => {
	const payload = rulesPayload(ruleSet.rules);

	test('passes the contract checks a site makes, its version included', async () => {
		await expect(checkPayload(JSON.parse(wireJson(payload)))).resolves.toEqual(payload);
	});

	test('is sent with every slash escaped, as WordPress sends it', () => {
		const wire = wireJson(payload);
		expect(wire).not.toMatch(/[^\\]\//);
		expect(wire).toContain('\\/');
		expect(JSON.parse(wire)).toEqual(payload);
	});
});
