/**
 * Rules indexed the way Redirection's database query selects them, and the
 * request matched the way its WordPress module tries them.
 */
import { sanitizeLocation } from './location.js';
import { lookupKey, pathMatches, readRequest, type RequestUrl } from './path.js';
import { appendQuery, passQuery, readQuery, SourceQuery } from './query.js';
import { compilePattern, keepRelative, patternMatches, replaceMatches, type Pattern } from './regex.js';
import type { CompileOptions, MatchOptions, RedirectRule, RuleMatch } from './types.js';
import { explode, type QueryTree } from './php.js';

/** Redirection files every regex rule under this key and tries them for every request. */
const REGEX_KEY = 'regex';

interface CompiledRule {
	rule: RedirectRule;
	/** Position in the rule list, which is Redirection's order. */
	position: number;
	/** A regex rule's pattern; null if it isn't a regex rule or doesn't compile. */
	pattern: Pattern | null;
}

/** Rules ready for matching. Build with `compileRules()`. */
export interface RuleIndex {
	readonly size: number;
	/** IDs of regex rules whose pattern JavaScript can't compile. They never match. */
	readonly uncompilable: readonly number[];
	/** @internal Rules by lookup key. */
	readonly byKey: ReadonlyMap<string, readonly CompiledRule[]>;
}

/** Index rules, given in Redirection's order (position, then ID). */
export function compileRules(rules: readonly RedirectRule[], options: CompileOptions = {}): RuleIndex {
	const byKey = new Map<string, CompiledRule[]>();
	const uncompilable: number[] = [];

	rules.forEach((rule, position) => {
		let pattern: Pattern | null = null;

		if (rule.regex) {
			pattern = compilePattern(rule.source, rule.ignoreCase);
			if (pattern === null) {
				uncompilable.push(rule.id);
				options.onWarning?.(
					`Rule ${String(rule.id)}: its pattern doesn't compile in JavaScript, so it never matches.`,
					rule.id,
				);
			}
		}

		// Filed under the key WordPress stored, as Redirection's query selects by
		// it. A regex rule's key is `regex`.
		const list = byKey.get(rule.key);
		const compiled = { rule, position, pattern };
		if (list) {
			list.push(compiled);
		} else {
			byKey.set(rule.key, [compiled]);
		}
	});

	return { size: rules.length, uncompilable, byKey };
}

/**
 * The redirect for a request, or null.
 *
 * `url` is the path and query as requested, such as `/old-page/?a=1`. As in
 * Redirection's `WordPress_Module::init()`, the candidates are the rules filed
 * under the request's lookup key, plus every regex rule, tried in order until
 * one gives a target.
 */
export function matchRule(index: RuleIndex, url: string, options: MatchOptions = {}): RuleMatch | null {
	if (index.size === 0) {
		return null;
	}

	const request = readRequest(url);
	if (request.decoded === '') {
		return null;
	}

	const candidates = candidatesFor(index, request.decoded);

	for (const candidate of candidates) {
		const location = targetFor(candidate, request);
		if (location !== null) {
			return { location, status: candidate.rule.status, ruleId: candidate.rule.id };
		}
	}

	// Only after no rule matched as written, so a rule for a particular query
	// still wins over one for the bare path, wherever the two are in the order.
	if (options.forwardQueryOnMiss && request.decoded.includes('?')) {
		for (const candidate of candidates) {
			const location = targetForwardingQuery(candidate, request);
			if (location !== null) {
				return { location, status: candidate.rule.status, ruleId: candidate.rule.id };
			}
		}
	}

	return null;
}

/** Whether a URL redirects. For sitemaps and alternate links, which shouldn't list one that does. */
export function hasRule(index: RuleIndex, url: string, options: MatchOptions = {}): boolean {
	return matchRule(index, url, options) !== null;
}

/**
 * The keys `Red_Item::get_for_matched_url()` selects by: the lookup key, the
 * key with the query attached (how `exactorder` rules, and rules saved before
 * Redirection 4.0, are stored), and `regex`. Sorted back into Redirection's
 * order.
 */
function candidatesFor(index: RuleIndex, decoded: string): CompiledRule[] {
	const key = lookupKey(decoded);
	const keyWithQuery = appendQuery(key, readQuery(decoded).params);

	const keys = new Set([key, keyWithQuery, REGEX_KEY]);
	const found: CompiledRule[] = [];
	for (const k of keys) {
		found.push(...(index.byKey.get(k) ?? []));
	}
	return found.sort((a, b) => a.position - b.position);
}

/** `Red_Item::get_match()` for a rule that matches on the URL and redirects to a URL. */
function targetFor({ rule, pattern }: CompiledRule, request: RequestUrl): string | null {
	if (rule.regex) {
		if (pattern === null || !patternMatches(pattern, request.decoded)) {
			return null;
		}
	} else if (!pathMatches(rule, request.decoded) || !new SourceQuery(rule.source, rule).matches(request.decoded)) {
		return null;
	}

	let target = rule.target;
	if (pattern !== null) {
		target = keepRelative(rule.target, replaceMatches(pattern, rule.target, request.original));
	}
	target = passQuery(target, request.original, rule);

	return usable(target);
}

/**
 * The `forwardQueryOnMiss` retry: the rule matched with the request's extra
 * parameters set aside, and those parameters carried to the target.
 *
 * Parameters the source names must still be in the request. They picked the
 * rule, so they aren't forwarded, and neither is one the target sets. A regex
 * rule is tried on the path alone, since an anchored pattern such as
 * `^/old/$` fails on any query.
 */
function targetForwardingQuery({ rule, pattern }: CompiledRule, request: RequestUrl): string | null {
	let target = rule.target;
	let named: QueryTree = new Map();

	if (rule.regex) {
		const path = explode(request.decoded, '?')[0];
		if (pattern === null || !patternMatches(pattern, path)) {
			return null;
		}
		target = keepRelative(rule.target, replaceMatches(pattern, rule.target, explode(request.original, '?')[0]));
	} else {
		const source = new SourceQuery(rule.source, { ignoreCase: rule.ignoreCase, query: 'pass' });
		if (!pathMatches(rule, request.decoded) || !source.matches(request.decoded)) {
			return null;
		}
		named = source.params;
	}

	if (target === '') {
		return null;
	}

	const kept = new Set([...named.keys(), ...readQuery(target).params.keys()].map((name) => name.toLowerCase()));
	const forwarded: QueryTree = new Map(
		[...readQuery(request.original).params].filter(([name]) => !kept.has(name.toLowerCase())),
	);

	return usable(appendQuery(target, forwarded));
}

/**
 * A target cleaned as WordPress cleans it, or null when there is none.
 *
 * `Red_Item::get_match()` moves on to the next rule when the target, after
 * replacement and query passing, is falsy in PHP: empty or `"0"`. Cleaning
 * comes later, in `wp_redirect()`, so a target that cleans to nothing (only
 * characters or raw bytes WordPress removes) still redirects, with an empty
 * `Location`.
 */
function usable(target: string): string | null {
	return target === '' || target === '0' ? null : sanitizeLocation(target);
}
