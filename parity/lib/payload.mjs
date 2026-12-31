// The rules endpoint's answer, and the example of it in contract/payload.json.
//
// GET /wp-json/wpdoctor/v1/redirects answers with the payload
//
//   { schema: 1, version, generatedAt, rules: RedirectRule[], skipped: { total, byReason } }
//
// - version: SHA-256, in lowercase hex, of the JSON of `rules` (no whitespace, slashes and
//   Unicode not escaped: what JSON.stringify gives). The same rules always give the same
//   version, which is also the response's ETag. Frontends compare versions; they needn't
//   compute one.
// - rules: Redirection's enabled rules that the frontend can serve, in Redirection's order (by
//   position, then ID), with their flags resolved.
// - skipped: the enabled rules left out, counted by the first reason that applies:
//   `condition` (the rule matches on more than the URL), `action` (it doesn't redirect to a
//   URL), `code` (its status isn't 300-399) and `empty-target` (no target and not a regex,
//   so Redirection never redirects with it). Every reason is listed, with 0 when none applies.
//
// The example pairs a few of Redirection's rows, as its table stores them, with the payload the
// plugin must answer for them. The plugin's tests insert the rows and compare; the frontend's
// client tests can read the payload. The rows and rules are written out by hand; this file
// computes the version and the counts, and checks the whole for consistency.
import { createHash } from 'node:crypto';
import { resolvedRule } from './contract.mjs';

export const SCHEMA = 1;
export const SKIP_REASONS = ['condition', 'action', 'code', 'empty-target'];

const PAYLOAD_FIELDS = ['schema', 'version', 'generatedAt', 'rules', 'skipped'];
const GENERATED_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

/**
 * The payload's version for a list of rules.
 *
 * @param {object[]} rules
 * @returns {string}
 */
export function rulesVersion(rules) {
	return createHash('sha256').update(JSON.stringify(rules), 'utf8').digest('hex');
}

/** Redirection's site-wide settings in the example: case and trailing slashes ignored. */
const OPTIONS = { flag_query: 'exact', flag_case: true, flag_trailing: true, flag_regex: false };

/**
 * One row of Redirection's rules table, with the columns the plugin reads, plus status and group.
 *
 * @param {number} id
 * @param {number} position
 * @param {Partial<Record<string, string | number | null>>} columns
 */
function item(id, position, columns) {
	return {
		id,
		url: '/',
		match_url: '/',
		match_data: null,
		regex: 0,
		position,
		group_id: 1,
		status: 'enabled',
		action_type: 'url',
		action_code: 301,
		action_data: '/',
		match_type: 'url',
		...columns,
	};
}

/** A source flags object as Redirection stores it in match_data. */
const source = (flags) => JSON.stringify({ source: flags });

const ITEMS = [
	// Plain rules: the site's flags, as match_data is empty.
	item(1, 1, { url: '/old-page', match_url: '/old-page', action_data: '/new-page' }),
	// Stored flags override the site's.
	item(2, 2, {
		url: '/Blog/Post',
		match_url: '/blog/post',
		match_data: source({ flag_query: 'pass', flag_case: false, flag_trailing: false, flag_regex: false }),
		action_code: 302,
		action_data: '/news/post',
	}),
	// The flag_regex quirk: the stored source lacks flag_regex, so the site's default (false)
	// wins over the regex column, and the rule is matched as a plain path.
	item(3, 3, {
		url: '^/archive/(\\d+)$',
		match_url: 'regex',
		match_data: source({ flag_query: 'exact', flag_case: true, flag_trailing: false }),
		regex: 1,
		action_data: '/posts/$1',
	}),
	// A regex forces the exact query mode, whatever is stored.
	item(4, 4, {
		url: '^/shop/(.*)$',
		match_url: 'regex',
		match_data: source({ flag_query: 'pass', flag_case: false, flag_trailing: false, flag_regex: true }),
		regex: 1,
		action_data: '/store/$1',
	}),
	// Exact query in order: the lookup key keeps the query.
	item(5, 5, {
		url: '/search?b=2&a=1',
		match_url: '/search?b=2&a=1',
		match_data: source({ flag_query: 'exactorder' }),
		action_code: 308,
		action_data: '/find',
	}),
	// A lower position comes first, whatever the ID.
	item(6, 0, { url: '/sale', match_url: '/sale', action_code: 307, action_data: 'https://shop.example.com/sale' }),
	// Disabled: not read at all, so neither served nor counted.
	item(7, 6, { url: '/retired', match_url: '/retired', status: 'disabled', action_data: '/archive' }),
	// Skipped, one for each reason.
	item(8, 7, { url: '/members', match_url: '/members', match_type: 'login', action_data: '/account' }),
	item(9, 8, { url: '/gone', match_url: '/gone', action_type: 'error', action_code: 410, action_data: '' }),
	item(10, 9, { url: '/moved', match_url: '/moved', action_code: 200, action_data: '/elsewhere' }),
	item(11, 10, { url: '/blank', match_url: '/blank', action_data: '' }),
	// A regex with an empty target still redirects: /amp/news becomes /news. It shares rule 5's
	// position, and comes after it, by ID.
	item(12, 5, {
		url: '^/amp',
		match_url: 'regex',
		match_data: source({ flag_regex: true }),
		regex: 1,
		action_data: '',
	}),
	// A pattern PCRE accepts and JavaScript can't compile (a possessive quantifier): served like
	// any rule, and reported back by the frontend as uncompilable (see notify.mjs).
	item(13, 11, {
		url: '^/feed/.*+$',
		match_url: 'regex',
		match_data: source({ flag_query: 'exact', flag_case: false, flag_trailing: false, flag_regex: true }),
		regex: 1,
		action_data: '/rss',
	}),
];

/** The rules the plugin serves for ITEMS, in Redirection's order. */
const RULES = [
	{
		id: 6,
		source: '/sale',
		key: '/sale',
		target: 'https://shop.example.com/sale',
		status: 307,
		regex: false,
		ignoreCase: true,
		ignoreTrailing: true,
		query: 'exact',
	},
	{
		id: 1,
		source: '/old-page',
		key: '/old-page',
		target: '/new-page',
		status: 301,
		regex: false,
		ignoreCase: true,
		ignoreTrailing: true,
		query: 'exact',
	},
	{
		id: 2,
		source: '/Blog/Post',
		key: '/blog/post',
		target: '/news/post',
		status: 302,
		regex: false,
		ignoreCase: false,
		ignoreTrailing: false,
		query: 'pass',
	},
	{
		id: 3,
		source: '^/archive/(\\d+)$',
		key: 'regex',
		target: '/posts/$1',
		status: 301,
		regex: false,
		ignoreCase: true,
		ignoreTrailing: false,
		query: 'exact',
	},
	{
		id: 4,
		source: '^/shop/(.*)$',
		key: 'regex',
		target: '/store/$1',
		status: 301,
		regex: true,
		ignoreCase: false,
		ignoreTrailing: false,
		query: 'exact',
	},
	{
		id: 5,
		source: '/search?b=2&a=1',
		key: '/search?b=2&a=1',
		target: '/find',
		status: 308,
		regex: false,
		ignoreCase: true,
		ignoreTrailing: true,
		query: 'exactorder',
	},
	{
		id: 12,
		source: '^/amp',
		key: 'regex',
		target: '',
		status: 301,
		regex: true,
		ignoreCase: true,
		ignoreTrailing: true,
		query: 'exact',
	},
	{
		id: 13,
		source: '^/feed/.*+$',
		key: 'regex',
		target: '/rss',
		status: 301,
		regex: true,
		ignoreCase: false,
		ignoreTrailing: false,
		query: 'exact',
	},
];

/** Why each skipped item is left out. */
const SKIPPED = { 8: 'condition', 9: 'action', 10: 'code', 11: 'empty-target' };

/**
 * The example: Redirection's settings and rows, and the payload for them, generated at
 * 2027-01-01T00:00:00Z.
 */
export function payloadExample() {
	const byReason = Object.fromEntries(SKIP_REASONS.map((reason) => [reason, 0]));
	for (const reason of Object.values(SKIPPED)) {
		byReason[reason] += 1;
	}
	return {
		redirection: { options: OPTIONS, items: ITEMS },
		payload: {
			schema: SCHEMA,
			version: rulesVersion(RULES),
			generatedAt: '2027-01-01T00:00:00Z',
			rules: RULES,
			skipped: { total: Object.keys(SKIPPED).length, byReason },
		},
	};
}

/**
 * Problems with a payload's shape: fields, schema, version, time, rules and counts. Empty when
 * there are none.
 *
 * @param {unknown} payload
 * @returns {string[]}
 */
export function payloadProblems(payload) {
	if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
		return ['the payload is not an object'];
	}
	const problems = [];
	if (JSON.stringify(Object.keys(payload)) !== JSON.stringify(PAYLOAD_FIELDS)) {
		problems.push(`the payload's fields are ${Object.keys(payload).join(', ')}; expected ${PAYLOAD_FIELDS.join(', ')}`);
	}
	if (payload.schema !== SCHEMA) {
		problems.push(`schema is ${JSON.stringify(payload.schema)}; expected ${SCHEMA}`);
	}
	if (typeof payload.generatedAt !== 'string' || !GENERATED_AT.test(payload.generatedAt)) {
		problems.push(`generatedAt ${JSON.stringify(payload.generatedAt)} is not a UTC time to the second`);
	}

	const rules = Array.isArray(payload.rules) ? payload.rules : [];
	if (!Array.isArray(payload.rules)) {
		problems.push('rules is not a list');
	}
	rules.forEach((rule, r) => {
		try {
			resolvedRule(rule, `rule ${r}`);
			if (rule.status < 300 || rule.status > 399) {
				problems.push(`rule ${r} has status ${rule.status}, which is not a redirect`);
			}
		} catch (error) {
			problems.push(error.message);
		}
	});
	if (payload.version !== rulesVersion(rules)) {
		problems.push(`version ${JSON.stringify(payload.version)} is not the SHA-256 of the rules' JSON`);
	}

	const skipped = payload.skipped;
	const byReason = skipped?.byReason;
	if (
		typeof byReason !== 'object' ||
		byReason === null ||
		JSON.stringify(Object.keys(byReason)) !== JSON.stringify(SKIP_REASONS)
	) {
		problems.push(`skipped.byReason must list ${SKIP_REASONS.join(', ')}, in that order`);
	} else {
		const counts = Object.values(byReason);
		if (!counts.every((count) => Number.isInteger(count) && count >= 0)) {
			problems.push('skipped.byReason has a count that is not a whole number');
		}
		if (skipped.total !== counts.reduce((sum, count) => sum + count, 0)) {
			problems.push(`skipped.total ${JSON.stringify(skipped.total)} is not the sum of skipped.byReason`);
		}
	}
	return problems;
}

/**
 * Problems with the example as a whole: the payload's own, and whether it accounts for the rows.
 * Every enabled row is served or skipped, and the rules come in Redirection's order.
 *
 * @param {ReturnType<typeof payloadExample>} example
 * @returns {string[]}
 */
export function exampleProblems({ redirection, payload }) {
	const problems = payloadProblems(payload);
	const enabled = redirection.items
		.filter((row) => row.status === 'enabled')
		.sort((a, b) => a.position - b.position || a.id - b.id)
		.map((row) => row.id);
	const served = payload.rules.map((rule) => rule.id);
	const order = enabled.filter((id) => served.includes(id));
	if (JSON.stringify(order) !== JSON.stringify(served)) {
		problems.push(`the rules are ${JSON.stringify(served)}; the enabled rows in order are ${JSON.stringify(enabled)}`);
	}
	if (enabled.length !== served.length + payload.skipped.total) {
		problems.push(`${enabled.length} enabled rows, but ${served.length} rules and ${payload.skipped.total} skipped`);
	}
	return problems;
}

/**
 * contract/payload.json: one row and one rule per line.
 *
 * @returns {string}
 */
export function payloadContract() {
	const { redirection, payload } = payloadExample();
	const list = (items, indent) =>
		`[\n${items.map((entry) => `${indent}  ${JSON.stringify(entry)}`).join(',\n')}\n${indent}]`;
	return [
		'{',
		'  "redirection": {',
		`    "options": ${JSON.stringify(redirection.options)},`,
		`    "items": ${list(redirection.items, '    ')}`,
		'  },',
		'  "payload": {',
		`    "schema": ${JSON.stringify(payload.schema)},`,
		`    "version": ${JSON.stringify(payload.version)},`,
		`    "generatedAt": ${JSON.stringify(payload.generatedAt)},`,
		`    "rules": ${list(payload.rules, '    ')},`,
		`    "skipped": ${JSON.stringify(payload.skipped)}`,
		'  }',
		'}',
		'',
	].join('\n');
}
