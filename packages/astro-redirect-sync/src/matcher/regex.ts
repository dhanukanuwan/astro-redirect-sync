/**
 * Regex rules, after Redirection's `Red_Regex` and
 * `Red_Match::get_target_regex_url()`.
 *
 * Redirection compiles patterns with PCRE, without its UTF-8 mode: a pattern
 * and the request are matched byte by byte, `.` matches one byte, and the `i`
 * flag only folds ASCII letters (`/CAFÉ/` doesn't match `^/café/`). To give
 * the same answers, patterns and requests are matched here in a byte form:
 * ASCII stays as it is, and each byte above 127 becomes a private-use
 * character, which has no upper or lower case.
 *
 * JavaScript's dialect covers what redirect patterns use in practice. A
 * pattern JavaScript can't compile never matches, as a pattern PCRE rejects
 * never matches in Redirection.
 */
import { explode, fromPhpBytes, rawUrlDecode, toPhpBytes } from './php.js';

const BYTE_BASE = 0xe000;

/** Text as PCRE sees it without UTF-8 mode: one character per byte, escaped bytes included. */
function toBytes(text: string): string {
	let bytes = '';
	for (const byte of toPhpBytes(text)) {
		bytes += String.fromCharCode(byte < 0x80 ? byte : BYTE_BASE + byte);
	}
	return bytes;
}

/** Back from the byte form to text. Bytes that aren't valid UTF-8 stay escaped. */
function fromBytes(bytes: string): string {
	return bytes.replace(/[\ue080-\ue0ff]+/g, (run) =>
		fromPhpBytes(Array.from(run, (char) => char.charCodeAt(0) - BYTE_BASE)),
	);
}

/** A rule's compiled pattern. */
export interface Pattern {
	readonly regex: RegExp;
}

/**
 * The rule's pattern: the source, decoded, with Redirection's `s` flag and
 * `i` for a case-insensitive rule. PHP's `@` delimiter and its escaping have
 * no JavaScript counterpart. Returns null when the pattern doesn't compile.
 */
export function compilePattern(source: string, ignoreCase: boolean): Pattern | null {
	try {
		return { regex: new RegExp(toBytes(rawUrlDecode(source.replaceAll(' ', '%20'))), ignoreCase ? 'si' : 's') };
	} catch {
		return null;
	}
}

/** `Red_Regex::is_match()`. */
export function patternMatches(pattern: Pattern, request: string): boolean {
	return pattern.regex.test(toBytes(request));
}

/** A replacement's group references, in the three spellings PHP accepts: `$1`, `${1}` and `\1`. */
const GROUP_REFERENCE = /\\(\d{1,2})|\$\{(\d{1,2})\}|\$(\d{1,2})/g;

/**
 * `Red_Regex::replace()`: every match in the request replaced by the target,
 * with group references filled in, then spaces escaped: `%20` in the path,
 * `+` in the query.
 */
export function replaceMatches(pattern: Pattern, target: string, request: string): string {
	const everyMatch = new RegExp(pattern.regex.source, `${pattern.regex.flags}g`);
	const targetBytes = toBytes(target);

	const replaced = fromBytes(
		toBytes(request).replace(everyMatch, (...args: unknown[]) => {
			const end = args.findIndex((arg) => typeof arg === 'number');
			const groups = args.slice(0, end) as (string | undefined)[];

			return targetBytes.replace(GROUP_REFERENCE, (_match, slash?: string, braced?: string, dollar?: string) => {
				return groups[Number(slash ?? braced ?? dollar)] ?? '';
			});
		}),
	);

	const [path, query, ...more] = explode(replaced, '?');
	if (query !== undefined && more.length === 0) {
		return `${path.replaceAll(' ', '%20')}?${query.replaceAll(' ', '+')}`;
	}
	return replaced.replaceAll(' ', '%20');
}

/**
 * `Red_Match::keep_target_relative()`: a target written relative to the site,
 * such as `/$1`, must not become `//other.example/…` once a captured value
 * starting with a slash fills it in. Browsers read that as a link to another
 * site, so the leading separators collapse to one slash.
 */
export function keepRelative(target: string, replaced: string): string {
	if (!target.startsWith('/') || target.startsWith('//')) {
		return replaced;
	}

	// Browsers read a backslash as a slash, and control characters are removed
	// on the way, so check the target as it will finally be read.
	// eslint-disable-next-line no-control-regex -- matching control characters is the point here.
	const asRead = replaced.replaceAll('\\', '/').replace(/[\x00-\x20\x7f]/g, '');
	if (!asRead.startsWith('//')) {
		return replaced;
	}

	// eslint-disable-next-line no-control-regex -- as above, the leading control characters are stripped.
	return replaced.replace(/^[/\\\x00-\x20\x7f]+/, '/');
}
