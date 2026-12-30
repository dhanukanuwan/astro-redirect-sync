/**
 * The query side of matching, after Redirection's `Red_Url_Query`.
 */
import { afterQuery } from './path.js';
import { buildQueryString, explode, isTree, parseQueryString, rawUrlEncode, toLower, type QueryTree } from './php.js';
import type { QueryMode } from './types.js';

/** `Red_Url_Query::RECURSION_LIMIT`. */
const MAX_DEPTH = 10;

/** A URL's query as Redirection reads it. */
export interface ParsedQuery {
	params: QueryTree;
	/** Set when the URL has a query that parses to nothing. It is then compared as written. */
	unparsed: string | null;
}

/** `Red_Url_Query::get_url_query()`. */
export function readQuery(url: string): ParsedQuery {
	const query = afterQuery(url);
	const params = parseQueryString(query);

	// A parameter written without `=` is null, not an empty string.
	for (const [name, value] of params) {
		if (value === '' && !url.includes(`${name}=`)) {
			params.set(name, null);
		}
	}

	// Where `parse_str` renamed a parameter (`a.b` to `a_b`), use the name as written.
	if (query !== '') {
		for (const part of query.split('&')) {
			const written = explode(part, '=')[0]
				.replaceAll('+', ' ')
				.replace(/\[|\]|%5B|%5D/g, '');
			const renamed = [...parseQueryString(part).keys()].join('');

			if (renamed !== written && params.has(renamed)) {
				const value = params.get(renamed) ?? null;
				params.delete(renamed);
				params.set(written, value);
			}
		}
	}

	return { params, unparsed: params.size === 0 && url.includes('?') ? query : null };
}

function sameText(a: string, b: string, ignoreCase: boolean): boolean {
	return ignoreCase ? toLower(a) === toLower(b) : a === b;
}

/** `Red_Url_Query::get_query_case()`: each name in lower case, mapped to the name as written. */
function namesByLowerCase(tree: QueryTree): Map<string, string> {
	return new Map([...tree.keys()].map((name) => [toLower(name), name]));
}

/**
 * `Red_Url_Query::get_query_same()`: the expected parameters that the actual
 * query also has, with the same value. Names are compared without case.
 */
function commonParams(expected: QueryTree, actual: QueryTree, ignoreCase: boolean, depth = 0): QueryTree {
	const common: QueryTree = new Map();
	if (depth > MAX_DEPTH) {
		return common;
	}

	const actualNames = namesByLowerCase(actual);

	for (const [lower, name] of namesByLowerCase(expected)) {
		const actualName = actualNames.get(lower);
		if (actualName === undefined) {
			continue;
		}

		const want = expected.get(name) ?? null;
		const got = actual.get(actualName) ?? null;

		if (isTree(want) && isTree(got)) {
			const nested = commonParams(want, got, ignoreCase, depth + 1);
			// PHP's empty() drops a match that is an empty array.
			if (nested.size === want.size && nested.size > 0) {
				common.set(name, nested);
			}
		} else if (typeof want === 'string' && typeof got === 'string') {
			if (sameText(want, got, ignoreCase)) {
				common.set(name, want);
			}
		} else if (want === null && got === null) {
			common.set(name, null);
		}
	}

	return common;
}

/** `Red_Url_Query::get_query_diff()`: what `from` has that `to` lacks or holds differently. */
export function missingParams(from: QueryTree, to: QueryTree, depth = 0): QueryTree {
	const missing: QueryTree = new Map();
	if (depth > MAX_DEPTH) {
		return missing;
	}

	for (const [name, value] of from) {
		const other = to.get(name);

		if (to.has(name) && isTree(value) && isTree(other)) {
			const nested = missingParams(value, other, depth + 1);
			if (nested.size > 0) {
				missing.set(name, nested);
			}
		} else if (!to.has(name) || isTree(value) || isTree(other) || other !== value) {
			missing.set(name, value);
		}
	}

	return missing;
}

/** The query flags a comparison needs. */
export interface QueryFlags {
	ignoreCase: boolean;
	query: QueryMode;
}

/** A rule's query, ready to compare with requests: `Red_Url_Query` built from the source. */
export class SourceQuery {
	/** The source's parameters as written. */
	readonly params: QueryTree;
	private readonly compared: QueryTree;
	private readonly unparsed: string | null;

	constructor(
		source: string,
		private readonly flags: QueryFlags,
	) {
		const written = readQuery(source);
		const lowered = flags.ignoreCase ? readQuery(toLower(source)) : written;
		this.params = written.params;
		this.compared = lowered.params;
		this.unparsed = lowered.unparsed ?? written.unparsed;
	}

	/** `Red_Url_Query::is_match()`. */
	matches(decodedRequest: string): boolean {
		const { ignoreCase, query } = this.flags;
		const request = ignoreCase ? toLower(decodedRequest) : decodedRequest;

		if (this.unparsed !== null) {
			return sameText(afterQuery(request), this.unparsed, ignoreCase);
		}

		const actual = readQuery(request).params;

		// Every parameter of the source must be in the request, in any order.
		if (commonParams(this.compared, actual, ignoreCase).size !== this.compared.size) {
			return false;
		}
		// Extra parameters are ignored, or for an exact match there must be none.
		if (query === 'ignore' || query === 'pass') {
			return true;
		}
		return missingParams(this.compared, actual).size === 0 && missingParams(actual, this.compared).size === 0;
	}
}

/**
 * `Red_Url_Query::build_url()`: the parameters appended to a URL, with a
 * value-less parameter written without `=`, and before any fragment.
 */
export function appendQuery(url: string, params: QueryTree): string {
	let query = buildQueryString(params).replace(/%5B\d*%5D/g, '[]');

	for (const [name, value] of params) {
		if (value === null) {
			const written = rawUrlEncode(name).replaceAll('%20', '+');
			query = query.replaceAll(`${written}=`, written);
		}
	}

	query = query.replaceAll('%252B', '+');
	if (query === '') {
		return url;
	}

	let base = url;
	const hash = base.indexOf('#');
	if (hash !== -1) {
		const fragment = base.slice(hash + 1);
		base = base.replaceAll(`#${fragment}`, '');
		query += `#${fragment}`;
	}

	return `${base}${base.includes('?') ? '&' : '?'}${query}`;
}

/**
 * `Red_Url_Query::add_to_target()`: for a `pass` rule, the request's
 * parameters are added to the target, except those the target sets itself.
 */
export function passQuery(target: string, originalRequest: string, flags: QueryFlags): string {
	if (flags.query !== 'pass' || target === '') {
		return target;
	}

	const targetParams = readQuery(target).params;
	const requestParams = readQuery(originalRequest).params;

	const added = missingParams(targetParams, requestParams);
	for (const [name, value] of missingParams(requestParams, targetParams)) {
		added.set(name, value);
	}
	for (const name of [...added.keys()]) {
		if (targetParams.has(name)) {
			added.delete(name);
		}
	}

	return appendQuery(target, added);
}
