/**
 * Reads the rules from the WordPress plugin's rules endpoint, and checks that they are the payload
 * the contract describes (`contract/payload.json` in the packages repository) before anything
 * uses them.
 */
import { WordPressError, type Payload, type WordPressClient } from '@wpdoctor/astro-redirect-sync-core';
import type { QueryMode, RedirectRule } from './matcher/types.js';

/** The rules endpoint, under the REST API's root. */
export const RULES_ROUTE = 'wpdoctor/v1/redirects';

/** Where this site reports a sync to WordPress, under the REST API's root. */
export const REPORT_ROUTE = 'wpdoctor/v1/redirects/report';

/** The payload's schema this package reads. */
export const RULES_SCHEMA = 1;

/** Why the plugin leaves an enabled rule out, in the order the payload counts them. */
export const SKIP_REASONS = ['condition', 'action', 'code', 'empty-target'] as const;

export type SkipReason = (typeof SKIP_REASONS)[number];

/** The rules endpoint's answer. */
export interface RulesPayload {
	schema: typeof RULES_SCHEMA;
	/** SHA-256, in lowercase hex, of the JSON of `rules`. */
	version: string;
	/** When WordPress built the payload, in UTC to the second. */
	generatedAt: string;
	rules: RedirectRule[];
	skipped: { total: number; byReason: Record<SkipReason, number> };
}

export type FetchedRules =
	| { modified: true; payload: RulesPayload }
	/** The rules of the version asked about are still current. */
	| { modified: false };

const PAYLOAD_FIELDS = ['schema', 'version', 'generatedAt', 'rules', 'skipped'];
const SKIPPED_FIELDS = ['total', 'byReason'];
const QUERY_MODES: readonly string[] = ['exact', 'exactorder', 'ignore', 'pass'] satisfies QueryMode[];
const RULE_FIELDS = {
	id: 'integer',
	source: 'string',
	key: 'string',
	target: 'string',
	status: 'status',
	regex: 'boolean',
	ignoreCase: 'boolean',
	ignoreTrailing: 'boolean',
	query: 'query',
} as const satisfies Record<keyof RedirectRule, string>;
const VERSION = /^[0-9a-f]{64}$/;
const GENERATED_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const MAX_PROBLEMS = 3;

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): value is number {
	return Number.isInteger(value) && (value as number) >= 0;
}

/** Problems with an object's fields: one missing, or one the contract doesn't know. */
function fieldProblems(value: Record<string, unknown>, fields: readonly string[], where: string): string[] {
	const missing = fields.filter((field) => !(field in value));
	const extra = Object.keys(value).filter((field) => !fields.includes(field));
	return [
		...(missing.length > 0 ? [`${where} has no ${missing.join(', ')}`] : []),
		...(extra.length > 0 ? [`${where} has fields the contract doesn't know: ${extra.join(', ')}`] : []),
	];
}

function ruleProblems(rule: unknown, where: string): string[] {
	if (!isObject(rule)) {
		return [`${where} isn't an object`];
	}
	const problems = fieldProblems(rule, Object.keys(RULE_FIELDS), where);
	for (const [field, type] of Object.entries(RULE_FIELDS)) {
		if (!(field in rule)) {
			continue;
		}
		const value = rule[field];
		const valid =
			type === 'integer'
				? Number.isInteger(value)
				: type === 'status'
					? Number.isInteger(value) && (value as number) >= 300 && (value as number) <= 399
					: type === 'query'
						? typeof value === 'string' && QUERY_MODES.includes(value)
						: typeof value === type;
		if (!valid) {
			problems.push(`${where} has an invalid ${field}: ${JSON.stringify(value)}`);
		}
	}
	return problems;
}

function skippedProblems(skipped: unknown): string[] {
	if (!isObject(skipped)) {
		return ["skipped isn't an object"];
	}
	const problems = fieldProblems(skipped, SKIPPED_FIELDS, 'skipped');
	const { byReason, total } = skipped;
	if (!isObject(byReason)) {
		return [...problems, "skipped.byReason isn't an object"];
	}
	problems.push(...fieldProblems(byReason, SKIP_REASONS, 'skipped.byReason'));
	const counts = SKIP_REASONS.map((reason) => byReason[reason]);
	if (!counts.every(isCount)) {
		problems.push('skipped.byReason has a count that is not a whole number');
	} else if (total !== counts.reduce((sum, count) => sum + count, 0)) {
		problems.push(`skipped.total ${JSON.stringify(total)} isn't the sum of skipped.byReason`);
	}
	return problems;
}

/** SHA-256, in lowercase hex, of the rules' JSON, as the plugin computes the version. */
export async function rulesVersion(rules: unknown[]): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(rules)));
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Checks a payload of schema 1 against the contract: every field present and none other, every
 * rule valid, the skipped counts adding up, and the version the SHA-256 of the rules, so a payload
 * cut short or changed on the way is refused.
 *
 * @throws {WordPressError} With kind `invalid-response`, listing the first problems.
 */
export async function rulesPayload(data: Payload): Promise<RulesPayload> {
	const problems = fieldProblems(data, PAYLOAD_FIELDS, 'the payload');
	const { version, generatedAt, rules, skipped } = data;
	if (typeof version !== 'string' || !VERSION.test(version)) {
		problems.push(`version ${JSON.stringify(version)} isn't 64 lowercase hex digits`);
	}
	if (typeof generatedAt !== 'string' || !GENERATED_AT.test(generatedAt)) {
		problems.push(`generatedAt ${JSON.stringify(generatedAt)} isn't a UTC time to the second`);
	}
	if (Array.isArray(rules)) {
		rules.forEach((rule, index) => problems.push(...ruleProblems(rule, `rule ${String(index)}`)));
	} else {
		problems.push("rules isn't a list");
	}
	problems.push(...skippedProblems(skipped));
	if (problems.length === 0 && Array.isArray(rules) && version !== (await rulesVersion(rules))) {
		problems.push("version isn't the SHA-256 of the rules: the payload was changed or cut short on the way");
	}

	if (problems.length > 0) {
		const more = problems.length > MAX_PROBLEMS ? `; and ${String(problems.length - MAX_PROBLEMS)} more` : '';
		throw new WordPressError(
			'invalid-response',
			`WordPress's rules aren't in the form this package reads: ${problems.slice(0, MAX_PROBLEMS).join('; ')}${more}.`,
			{ status: 200 },
		);
	}
	return data as unknown as RulesPayload;
}

/**
 * Fetches the rules. With the version the caller holds, WordPress answers 304 when it is still
 * current, and nothing is downloaded.
 *
 * @throws {WordPressError} When WordPress can't be reached, refuses the request, or answers with
 *   anything but a valid payload of schema 1.
 */
export async function fetchRules(client: WordPressClient, version?: string): Promise<FetchedRules> {
	const result = await client.get(RULES_ROUTE, {
		schema: RULES_SCHEMA,
		ifNoneMatch: version === undefined ? undefined : `"${version}"`,
	});
	if (result.status === 304) {
		return { modified: false };
	}
	return { modified: true, payload: await rulesPayload(result.data) };
}
