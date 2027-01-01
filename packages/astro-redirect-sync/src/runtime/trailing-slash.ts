/**
 * The rules Astro's `trailingSlash` setting keeps from the middleware.
 *
 * Astro answers a path it would spell otherwise with a redirect of its own, before any middleware
 * runs (`redirectTrailingSlash()` in Astro's `core/routing/trailing-slash-handler.js`). With
 * `'always'` it adds the slash, unless the last segment has a file extension. With `'never'` it
 * takes the slash away. With any setting it collapses two or more slashes at the end. It leaves
 * `/` alone, and paths that start with `/_`, `/@`, `/.` or `//`.
 *
 * A rule that matches only paths Astro redirects so never fires: the middleware sees the path
 * Astro redirected to, which the rule doesn't match. In WordPress it would have.
 */
import { pathOf, trimTrailingSlash } from '../matcher/path.js';
import { compilePattern } from '../matcher/regex.js';
import type { RedirectRule } from '../matcher/types.js';

/** Astro's `trailingSlash` setting. */
export type TrailingSlash = 'always' | 'never' | 'ignore';

export const TRAILING_SLASH_SETTINGS: readonly TrailingSlash[] = ['always', 'never', 'ignore'];

const INTERNAL_PREFIXES = new Set(['/_', '/@', '/.', '//']);
const JUST_SLASHES = /^\/{2,}$/;
const WITH_FILE_EXTENSION = /\/[^/]+\.\w+$/;
const MANY_TRAILING_SLASHES = /\/{2,}$/;

/** `isInternalPath()` in Astro's `@astrojs/internal-helpers/path`. */
function isInternal(path: string): boolean {
	return INTERNAL_PREFIXES.has(path.slice(0, 2).replace(/\\/g, '/')) && !JUST_SLASHES.test(path);
}

/** Whether Astro hands a path to the middleware as it is, rather than redirecting it. */
export function astroKeeps(trailingSlash: TrailingSlash, path: string): boolean {
	if (path === '/' || isInternal(path)) {
		return true;
	}
	if (MANY_TRAILING_SLASHES.test(path)) {
		return false;
	}
	if (trailingSlash === 'always') {
		return path.endsWith('/') || WITH_FILE_EXTENSION.test(path);
	}
	if (trailingSlash === 'never') {
		return !path.endsWith('/');
	}
	return true;
}

/**
 * Whether a rule that isn't a regex rule matches a path Astro keeps. Its path matches as written,
 * or, with "Ignore trailing slashes", with one slash more or less at the end (`pathMatches()`).
 * Case doesn't change a slash or an extension. A source that doesn't start with `/` matches no
 * request in WordPress either, so it isn't this check's to report.
 */
function plainReachable(rule: RedirectRule, trailingSlash: TrailingSlash): boolean {
	const path = pathOf(rule.source.replaceAll(' ', '%20'));
	if (!path.startsWith('/')) {
		return true;
	}
	if (!rule.ignoreTrailing) {
		return astroKeeps(trailingSlash, path);
	}
	// A request matches when it trims to what the source trims to: that path with one slash more,
	// and the path itself unless trimming would take a slash from it too.
	const trimmed = trimTrailingSlash(path);
	const matches = trimTrailingSlash(trimmed) === trimmed ? [trimmed, `${trimmed}/`] : [`${trimmed}/`];
	return matches.some((request) => astroKeeps(trailingSlash, request));
}

// What a pattern can match, in coarse classes of characters: the ones Astro's check looks at, and
// everything else. A set is a bit mask of them.
const SLASH = 1;
const QUESTION = 2;
const DOT = 4;
/** `_` and `@`, which with `.` and `/` make a path one of Astro's internal ones. */
const INTERNAL = 8;
const OTHER = 16;
const ANY = SLASH | QUESTION | DOT | INTERNAL | OTHER;

/** The class of one character. */
function classOf(char: string): number {
	switch (char) {
		case '/':
			return SLASH;
		case '?':
			return QUESTION;
		case '.':
			return DOT;
		case '_':
		case '@':
			return INTERNAL;
		default:
			return OTHER;
	}
}

/** A part of a pattern that matches text, repeated `min` times or more. */
interface Part {
	/** The classes of the characters it can start with, end with, and hold. */
	first: number;
	last: number;
	any: number;
	/** Whether it can match nothing. */
	empty: boolean;
}

/** Parts in a row, as one. */
function sequence(parts: readonly Part[]): Part {
	let first = 0;
	for (const part of parts) {
		first |= part.first;
		if (!part.empty) {
			break;
		}
	}
	let last = 0;
	for (const part of [...parts].reverse()) {
		last |= part.last;
		if (!part.empty) {
			break;
		}
	}
	return {
		first,
		last,
		any: parts.reduce((all, part) => all | part.any, 0),
		empty: parts.every((part) => part.empty),
	};
}

const single = (classes: number): Part => ({ first: classes, last: classes, any: classes, empty: false });

/** Thrown for anything the analysis doesn't follow, such as `|` or a lookahead. */
class Unknown extends Error {}

/**
 * A reader of the JavaScript patterns Redirection's are compiled to (`compilePattern()`), without
 * the `u` flag. It follows literals, escapes, `.`, character classes, groups and quantifiers, and
 * gives up on the rest: alternation, lookaround, backreferences, word boundaries and anchors other
 * than the outer `^` and `$`. What it says a part can match is never less than what it can.
 */
class PatternReader {
	private at = 0;

	constructor(private readonly text: string) {}

	/** The parts up to the end, or to the `)` that closes the group being read. */
	parts(inGroup: boolean): Part[] {
		const parts: Part[] = [];
		while (this.at < this.text.length) {
			const char = this.text[this.at];
			if (char === ')') {
				if (!inGroup) {
					throw new Unknown();
				}
				return parts;
			}
			parts.push(this.quantified(this.atom()));
		}
		if (inGroup) {
			throw new Unknown();
		}
		return parts;
	}

	private atom(): Part {
		const char = this.text[this.at++];
		switch (char) {
			case '(':
				return this.group();
			case '[':
				return single(this.characterClass());
			case '.':
				return single(ANY);
			case '\\':
				return single(this.escape(false));
			case '|':
			case '^':
			case '$':
			case '*':
			case '+':
			case '?':
			case '{':
			case undefined:
				throw new Unknown();
			default:
				return single(classOf(char));
		}
	}

	private group(): Part {
		if (this.text[this.at] === '?') {
			const kind = this.text.slice(this.at, this.at + 3);
			if (kind.startsWith('?:')) {
				this.at += 2;
			} else if (/^\?<[A-Za-z_$]/.test(kind)) {
				const close = this.text.indexOf('>', this.at);
				if (close === -1) {
					throw new Unknown();
				}
				this.at = close + 1;
			} else {
				throw new Unknown();
			}
		}
		const inner = sequence(this.parts(true));
		this.at++;
		return inner;
	}

	/** A quantifier after a part, if there is one: `?`, `*` and `{0,…}` let it match nothing. */
	private quantified(part: Part): Part {
		const rest = this.text.slice(this.at);
		const braces = /^\{(\d+)(,\d*)?\}/.exec(rest);
		let min: number;
		if (rest.startsWith('*') || rest.startsWith('?')) {
			min = 0;
			this.at++;
		} else if (rest.startsWith('+')) {
			min = 1;
			this.at++;
		} else if (braces !== null) {
			min = Number(braces[1]);
			this.at += braces[0].length;
		} else {
			return part;
		}
		if (this.text[this.at] === '?') {
			this.at++;
		}
		return min === 0 ? { ...part, empty: true } : part;
	}

	/** The classes an escape can match; in a character class, `\b` is a backspace. */
	private escape(inClass: boolean): number {
		const char = this.text[this.at++];
		if (char === undefined) {
			throw new Unknown();
		}
		switch (char) {
			case 'd':
			case 's':
			case 't':
			case 'n':
			case 'r':
			case 'v':
			case 'f':
				return OTHER;
			case 'w':
				return INTERNAL | OTHER;
			case 'D':
			case 'S':
			case 'W':
				return ANY;
			case 'x':
				return this.code(2);
			case 'u':
				return this.code(4);
			case 'b':
				if (inClass) {
					return OTHER;
				}
				throw new Unknown();
			default:
				// Punctuation stands for itself. Letters and digits may mean something else.
				if (/[A-Za-z0-9]/.test(char)) {
					throw new Unknown();
				}
				return classOf(char);
		}
	}

	private code(digits: number): number {
		const hex = this.text.slice(this.at, this.at + digits);
		if (!new RegExp(`^[0-9A-Fa-f]{${String(digits)}}$`).test(hex)) {
			throw new Unknown();
		}
		this.at += digits;
		return classOf(String.fromCharCode(Number.parseInt(hex, 16)));
	}

	/** The classes a character class can match, read from after its `[` to after its `]`. */
	private characterClass(): number {
		const negated = this.text[this.at] === '^';
		if (negated) {
			this.at++;
		}
		// The characters of interest the class holds, one by one, so that a negation is exact.
		const held = new Set<string>();
		let other = false;
		const special = ['/', '?', '.', '_', '@'];
		const add = (classes: number, char?: string) => {
			if (char !== undefined) {
				if (special.includes(char)) {
					held.add(char);
				} else {
					other = true;
				}
				return;
			}
			// An escape such as \w: only its classes are known, so no negation of it is exact.
			if (negated && classes !== OTHER) {
				throw new Unknown();
			}
			for (const char of special) {
				if (classes & classOf(char)) {
					held.add(char);
				}
			}
			other ||= (classes & OTHER) !== 0;
		};

		// In JavaScript `[]` matches nothing and `[^]` anything: rare enough to give up on.
		if (this.text[this.at] === ']') {
			throw new Unknown();
		}
		for (;;) {
			const char = this.text[this.at++];
			if (char === undefined) {
				throw new Unknown();
			}
			if (char === ']') {
				break;
			}
			let low: string | undefined = char;
			if (char === '\\') {
				const before = this.at;
				const classes = this.escape(true);
				const escaped = this.text.slice(before, this.at);
				// A single character, such as \/ or \x2F, can start a range; \d and the like can't.
				low = escaped.length === 1 && !/[dDsSwW]/.test(escaped) ? escaped : undefined;
				if (/^[xu]/.test(escaped)) {
					low = String.fromCharCode(Number.parseInt(escaped.slice(1), 16));
				}
				if (low === undefined) {
					add(classes);
					continue;
				}
				if (/^[bdstnrvf]$/.test(escaped)) {
					low = '\u0001';
				}
			}
			if (this.text[this.at] === '-' && this.text[this.at + 1] !== ']' && this.text[this.at + 1] !== undefined) {
				this.at++;
				let high = this.text[this.at++];
				if (high === '\\') {
					const before = this.at;
					this.escape(true);
					const escaped = this.text.slice(before, this.at);
					if (/^[xu]/.test(escaped)) {
						high = String.fromCharCode(Number.parseInt(escaped.slice(1), 16));
					} else if (escaped.length === 1 && !/[A-Za-z0-9]/.test(escaped)) {
						high = escaped;
					} else {
						throw new Unknown();
					}
				}
				if (high === undefined || high < low) {
					throw new Unknown();
				}
				const inRange = special.filter((char) => char >= low && char <= high);
				for (const char of inRange) {
					held.add(char);
				}
				other ||= high.charCodeAt(0) - low.charCodeAt(0) + 1 > inRange.length;
				continue;
			}
			add(classOf(low), low);
		}

		if (!negated) {
			return special.reduce((classes, char) => (held.has(char) ? classes | classOf(char) : classes), other ? OTHER : 0);
		}
		// A negated class matches every character of interest it doesn't hold, and others besides.
		return special.reduce((classes, char) => (held.has(char) ? classes : classes | classOf(char)), OTHER);
	}
}

/**
 * Whether a regex rule may match a path Astro keeps. It says no only when it is sure, for a
 * pattern anchored with `^/` and `$` that can't match a `?`, so that what it matches is a whole
 * path with no query. Under `'always'` such a path is redirected when it can't end with `/` and
 * can't hold a `.`, for a file extension. Under `'never'` it is redirected when it must end with
 * `/`. Either way the path must not be able to be `/` or an internal one.
 */
function regexReachable(rule: RedirectRule, trailingSlash: TrailingSlash): boolean {
	if (trailingSlash === 'ignore') {
		return true;
	}
	const pattern = compilePattern(rule.source, rule.ignoreCase);
	if (pattern === null) {
		// It never matches anywhere, and the answer reports it as uncompilable.
		return true;
	}
	const text = pattern.regex.source;
	if (!text.startsWith('^\\/') || !text.endsWith('$') || /(?:^|[^\\])(?:\\\\)*\\\$$/.test(text)) {
		return true;
	}
	let rest: Part;
	try {
		rest = sequence(new PatternReader(text.slice(3, -1)).parts(false));
	} catch (error) {
		if (error instanceof Unknown) {
			return true;
		}
		throw error;
	}
	if (rest.any & QUESTION || rest.empty || rest.first & (SLASH | DOT | INTERNAL)) {
		return true;
	}
	return trailingSlash === 'always' ? (rest.last & SLASH) !== 0 || (rest.any & DOT) !== 0 : rest.last !== SLASH;
}

/**
 * IDs of the rules that never fire on a site with this `trailingSlash` setting, because Astro
 * redirects every path they match before the middleware sees it. Ascending, each once.
 */
export function unreachableRules(rules: readonly RedirectRule[], trailingSlash: TrailingSlash): number[] {
	const ids = rules
		.filter((rule) => !(rule.regex ? regexReachable(rule, trailingSlash) : plainReachable(rule, trailingSlash)))
		.map((rule) => rule.id);
	return [...new Set(ids)].sort((a, b) => a - b);
}
