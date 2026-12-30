/**
 * PHP's string and URL functions, as far as Redirection's matching relies on
 * them. Redirection runs on PHP; matching has to give the same answers here.
 *
 * PHP works on bytes and JavaScript on UTF-16 code units. Valid UTF-8 maps to
 * text one to one. A byte that isn't part of valid UTF-8, such as the 0xE9 of
 * an old Latin-1 link (`/caf%E9`), is held as a lone surrogate U+DC80–U+DCFF,
 * as Python's `surrogateescape` does: valid UTF-8 never decodes to one, so the
 * byte comes back unchanged wherever the text is turned into bytes again.
 */

/** A query string parsed as PHP's `parse_str` parses it: ordered, and nested for `a[b]=1`. */
export type QueryValue = string | null | QueryTree;
export type QueryTree = Map<string, QueryValue>;

export const isTree = (value: QueryValue | undefined): value is QueryTree => value instanceof Map;

/** Byte 0x80–0xFF outside valid UTF-8 ↔ U+DC80–U+DCFF. */
const ESCAPED_BYTE = 0xdc00;
const HAS_ESCAPED_BYTE = /[\udc80-\udcff]/;

/**
 * PHP's `explode()`. The result always has a first piece, which the type says,
 * so callers don't need a fallback for an index that can't be missing.
 */
export function explode(text: string, separator: string): [string, ...string[]] {
	return text.split(separator) as [string, ...string[]];
}

/**
 * The bytes PHP holds for a text: UTF-8, with each escaped byte as itself. A
 * lone surrogate outside the escaped range, which PHP can't produce, becomes
 * U+FFFD, as `TextEncoder` makes it.
 */
export function toPhpBytes(text: string): number[] {
	const bytes: number[] = [];
	for (let i = 0; i < text.length; i++) {
		const unit = text.charCodeAt(i);
		if (unit < 0x80) {
			bytes.push(unit);
			continue;
		}
		if (unit >= 0xdc80 && unit <= 0xdcff) {
			bytes.push(unit - ESCAPED_BYTE);
			continue;
		}

		let point = unit;
		const next = text.charCodeAt(i + 1);
		if (unit >= 0xd800 && unit <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
			point = 0x10000 + ((unit - 0xd800) << 10) + (next - 0xdc00);
			i++;
		} else if (unit >= 0xd800 && unit <= 0xdfff) {
			point = 0xfffd;
		}

		if (point < 0x800) {
			bytes.push(0xc0 | (point >> 6), 0x80 | (point & 0x3f));
		} else if (point < 0x10000) {
			bytes.push(0xe0 | (point >> 12), 0x80 | ((point >> 6) & 0x3f), 0x80 | (point & 0x3f));
		} else {
			bytes.push(
				0xf0 | (point >> 18),
				0x80 | ((point >> 12) & 0x3f),
				0x80 | ((point >> 6) & 0x3f),
				0x80 | (point & 0x3f),
			);
		}
	}
	return bytes;
}

/** Each byte of an invalid sequence, escaped. */
const escapeBytes = (bytes: number[]): string => String.fromCharCode(...bytes.map((byte) => ESCAPED_BYTE + byte));

/** Bytes as a string of one character per byte, which indexes without undefined. */
function binary(bytes: Iterable<number>): string {
	let text = '';
	for (const byte of bytes) {
		text += String.fromCharCode(byte);
	}
	return text;
}

/**
 * Bytes back to text. Valid UTF-8 is decoded; each maximal invalid subpart (a
 * byte that can't start a sequence, or a sequence cut short, as the WHATWG
 * decoder splits them) is passed to `invalid`, which by default escapes each
 * of its bytes.
 */
export function fromPhpBytes(bytes: Iterable<number>, invalid: (subpart: number[]) => string = escapeBytes): string {
	const raw = binary(bytes);
	let text = '';
	let i = 0;
	while (i < raw.length) {
		const lead = raw.charCodeAt(i);
		if (lead < 0x80) {
			text += String.fromCharCode(lead);
			i++;
			continue;
		}

		let needed: number;
		let point: number;
		let lower = 0x80;
		let upper = 0xbf;
		if (lead >= 0xc2 && lead <= 0xdf) {
			needed = 1;
			point = lead & 0x1f;
		} else if (lead >= 0xe0 && lead <= 0xef) {
			needed = 2;
			point = lead & 0x0f;
			lower = lead === 0xe0 ? 0xa0 : lower;
			upper = lead === 0xed ? 0x9f : upper;
		} else if (lead >= 0xf0 && lead <= 0xf4) {
			needed = 3;
			point = lead & 0x07;
			lower = lead === 0xf0 ? 0x90 : lower;
			upper = lead === 0xf4 ? 0x8f : upper;
		} else {
			text += invalid([lead]);
			i++;
			continue;
		}

		let end = i + 1;
		for (; needed > 0 && end < raw.length; needed--, end++) {
			const byte = raw.charCodeAt(end);
			if (byte < lower || byte > upper) {
				break;
			}
			point = (point << 6) | (byte & 0x3f);
			lower = 0x80;
			upper = 0xbf;
		}
		text +=
			needed === 0 ? String.fromCodePoint(point) : invalid(Array.from(raw.slice(i, end), (char) => char.charCodeAt(0)));
		i = end;
	}
	return text;
}

/**
 * `rawurldecode()`: each `%` with two hex digits becomes that byte. Bytes that
 * don't form valid UTF-8 are escaped, so they survive to be encoded again.
 */
export function rawUrlDecode(text: string): string {
	if (!text.includes('%')) {
		return text;
	}
	const decoded = binary(toPhpBytes(text)).replace(/%([0-9a-f]{2})/gi, (_match, hex: string) =>
		String.fromCharCode(Number.parseInt(hex, 16)),
	);
	return fromPhpBytes(Array.from(decoded, (char) => char.charCodeAt(0)));
}

/** `urldecode()`: `rawurldecode()`, and `+` is a space. */
export function urlDecode(text: string): string {
	return rawUrlDecode(text.replaceAll('+', ' '));
}

/** `rawurlencode()`: every byte except `A-Z a-z 0-9 - _ . ~` is escaped. */
export function rawUrlEncode(text: string): string {
	let encoded = '';
	for (const byte of toPhpBytes(text)) {
		const char = String.fromCharCode(byte);
		encoded += /[A-Za-z0-9\-_.~]/.test(char) ? char : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
	}
	return encoded;
}

/** `urlencode()`: `rawurlencode()`, but `~` is escaped and a space is `+`. */
export function urlEncode(text: string): string {
	return rawUrlEncode(text).replaceAll('~', '%7E').replaceAll('%20', '+');
}

/**
 * `mb_strtolower()`, as `Red_Url_Path::to_lower()` uses it. It replaces each
 * maximal invalid subpart with its substitute character, `?`, so `/CAF%C9` and
 * `/caf%E9` both lower to `/caf?`.
 */
export function toLower(text: string): string {
	if (!HAS_ESCAPED_BYTE.test(text)) {
		return text.toLowerCase();
	}
	return fromPhpBytes(toPhpBytes(text), () => '?').toLowerCase();
}

/**
 * `parse_str()`. `+` and escapes are decoded, spaces and dots in a name
 * become `_`, and `a[]=1` or `a[b]=1` build nested values.
 */
export function parseQueryString(query: string): QueryTree {
	const tree: QueryTree = new Map();

	for (const pair of query.split('&')) {
		if (pair === '') {
			continue;
		}

		const equals = pair.indexOf('=');
		const name = urlDecode(equals === -1 ? pair : pair.slice(0, equals)).replace(/^ +/, '');
		const value = equals === -1 ? '' : urlDecode(pair.slice(equals + 1));
		if (name === '') {
			continue;
		}

		// The name before the first `[`, then one or more `[...]` segments.
		const brackets = /^[^[]*(?:\[[^\]]*\])+/.exec(name);
		const head = name.slice(0, name.indexOf('['));
		const base = phpVariableName(brackets ? head : name.replace('[', '_'));
		if (base === '') {
			continue;
		}

		if (!brackets) {
			tree.set(base, value);
			continue;
		}

		const path = [...brackets[0].slice(head.length).matchAll(/\[[^\]]*\]/g)].map((match) => match[0].slice(1, -1));
		let parent = tree;
		let key = base;

		for (const segment of path) {
			let child = parent.get(key);
			if (!isTree(child)) {
				child = new Map();
				parent.set(key, child);
			}
			parent = child;
			key = segment === '' ? String(nextListIndex(child)) : segment;
		}

		parent.set(key, value);
	}

	return tree;
}

/** PHP turns spaces and dots in a request variable's name into underscores. */
function phpVariableName(name: string): string {
	return name.replace(/[ .]/g, '_');
}

/** Where `a[]=` appends: one past the largest integer key so far. */
function nextListIndex(tree: QueryTree): number {
	let next = 0;
	for (const key of tree.keys()) {
		if (/^(?:0|[1-9]\d*)$/.test(key)) {
			next = Math.max(next, Number(key) + 1);
		}
	}
	return next;
}

/** `http_build_query()`, with a null value written as an empty one. */
export function buildQueryString(tree: QueryTree, prefix?: string): string {
	const pairs: string[] = [];

	for (const [key, value] of tree) {
		const name = prefix === undefined ? urlEncode(key) : `${prefix}%5B${urlEncode(key)}%5D`;

		if (isTree(value)) {
			const nested = buildQueryString(value, name);
			if (nested !== '') {
				pairs.push(nested);
			}
		} else {
			pairs.push(`${name}=${urlEncode(value ?? '')}`);
		}
	}

	return pairs.join('&');
}
