/**
 * PHP's string and URL functions, as far as Redirection's matching relies on
 * them. Redirection runs on PHP; matching has to give the same answers here.
 *
 * PHP works on bytes and JavaScript on UTF-16 code units. The two agree for
 * valid UTF-8. A URL with invalid UTF-8 can compare differently.
 */

/** A query string parsed as PHP's `parse_str` parses it: ordered, and nested for `a[b]=1`. */
export type QueryValue = string | null | QueryTree;
export type QueryTree = Map<string, QueryValue>;

export const isTree = (value: QueryValue | undefined): value is QueryTree => value instanceof Map;

const PERCENT_RUN = /(?:%[0-9a-f]{2})+/gi;

/**
 * PHP's `explode()`. The result always has a first piece, which the type says,
 * so callers don't need a fallback for an index that can't be missing.
 */
export function explode(text: string, separator: string): [string, ...string[]] {
	return text.split(separator) as [string, ...string[]];
}

/**
 * `rawurldecode()`. A run of escapes that isn't valid UTF-8 has its ASCII
 * bytes decoded and the rest left as written, since JavaScript strings can't
 * hold the raw bytes.
 */
export function rawUrlDecode(text: string): string {
	return text.replace(PERCENT_RUN, (run) => {
		try {
			return decodeURIComponent(run);
		} catch {
			return run.replace(/%([0-7][0-9a-f])/gi, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
		}
	});
}

/** `urldecode()`: `rawurldecode()`, and `+` is a space. */
export function urlDecode(text: string): string {
	return rawUrlDecode(text.replaceAll('+', ' '));
}

/** `rawurlencode()`: everything except `A-Z a-z 0-9 - _ . ~` is escaped. */
export function rawUrlEncode(text: string): string {
	let encoded: string;
	try {
		encoded = encodeURIComponent(text);
	} catch {
		// A lone surrogate has no UTF-8 form. PHP never produces one.
		return text;
	}
	return encoded.replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

/** `urlencode()`: `rawurlencode()`, but `~` is escaped and a space is `+`. */
export function urlEncode(text: string): string {
	return rawUrlEncode(text).replaceAll('~', '%7E').replaceAll('%20', '+');
}

/** `mb_strtolower()`, as `Red_Url_Path::to_lower()` uses it. */
export function toLower(text: string): string {
	return text.toLowerCase();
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
