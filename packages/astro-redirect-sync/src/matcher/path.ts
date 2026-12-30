/**
 * The path side of matching, after Redirection's `Red_Url_Path`,
 * `Red_Url_Match` and `Red_Url_Request`.
 */
import { explode, rawUrlDecode, rawUrlEncode, toLower, urlDecode } from './php.js';
import type { RedirectRule } from './types.js';

/** A request URL in the two forms Redirection compares. */
export interface RequestUrl {
	/** Decoded throughout. Paths and queries are matched against this. */
	decoded: string;
	/** Decoded in its path, with the query as sent. Regex replacement and query passing use this. */
	original: string;
}

/** `Red_Url_Request`: the decoded URL, and the original with only its path decoded. */
export function readRequest(url: string): RequestUrl {
	const decoded = rawUrlDecode(url);
	// Like PHP's explode('?'): the decoded part before the first mark, and the sent part
	// between the first and second marks.
	const decodedMark = decoded.indexOf('?');
	const sentQuery = url.split('?')[1];

	if (decodedMark !== -1 && sentQuery !== undefined) {
		return { decoded, original: `${decoded.slice(0, decodedMark)}?${sentQuery}` };
	}
	return { decoded, original: decoded };
}

/** Where a query starts. Redirection treats `\?` in a source as an escaped query mark. */
function queryStart(url: string): { at: number; length: number } | null {
	const mark = url.indexOf('?');
	if (mark === -1) {
		return null;
	}
	const escaped = url.indexOf('\\?');
	return escaped !== -1 && escaped < mark ? { at: escaped, length: 2 } : { at: mark, length: 1 };
}

/** `Red_Url_Path::get_query_before()`. */
export function beforeQuery(url: string): string {
	const start = queryStart(url);
	return start === null ? url : url.slice(0, start.at);
}

/** `Red_Url_Query::get_query_after()`. */
export function afterQuery(url: string): string {
	const start = queryStart(url);
	return start === null ? '' : url.slice(start.at + start.length);
}

/** `Red_Url_Path::get_path_component()`: the decoded path, with any scheme and host removed. */
export function pathOf(url: string): string {
	let path = url;

	// As PHP's explode('://'): the host and path come from the second piece.
	const [scheme, afterScheme] = explode(url, '://');
	if (afterScheme !== undefined && /^https?$/.test(scheme)) {
		path = `/${afterScheme.split('/').slice(1).join('/')}`;
	}

	return urlDecode(beforeQuery(path));
}

/** `Red_Url_Path::get_without_trailing_slash()`: `/` itself is kept. */
export function trimTrailingSlash(path: string): string {
	return path === '/' ? path : path.replace(/\/$/, '');
}

/** `Red_Url_Path::is_match()`. */
export function pathMatches(rule: RedirectRule, decodedRequest: string): boolean {
	// `Red_Url` escapes spaces in the source before anything reads it.
	let expected = pathOf(rule.source.replaceAll(' ', '%20'));
	let actual = pathOf(decodedRequest);

	if (rule.ignoreTrailing) {
		expected = trimTrailingSlash(expected);
		actual = trimTrailingSlash(actual);
	}
	if (rule.ignoreCase) {
		expected = toLower(expected);
		actual = toLower(actual);
	}

	return expected === actual;
}

/** Characters `Red_Url_Match::get_url()` leaves unescaped in a lookup key. */
const KEY_SAFE_CHARACTERS = ['/', ':', '[', ']', '@', '~', ',', '(', ')', ';'];

/**
 * `Red_Url_Match::get_url()`: the key Redirection files a rule under, computed
 * here from the request. The path without its trailing slash, escaped and in
 * lower case.
 *
 * Redirection also looks rules up by this key with the query attached
 * (`get_url_with_params()`). It saves `exactorder` rules under that form, as
 * did versions before 4.0. See `candidatesFor()` in compile.ts.
 */
export function lookupKey(decodedRequest: string): string {
	let key = rawUrlEncode(trimTrailingSlash(pathOf(decodedRequest)));
	for (const char of KEY_SAFE_CHARACTERS) {
		key = key.replaceAll(rawUrlEncode(char), char);
	}
	key = toLower(key);
	return key === '' ? '/' : key;
}
