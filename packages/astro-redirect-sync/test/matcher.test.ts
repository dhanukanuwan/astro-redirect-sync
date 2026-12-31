import { describe, expect, test } from 'vitest';
import { compileRules, hasRule, matchRule, sanitizeLocation, type RedirectRule } from '../src/matcher/index.js';
import { lookupKey } from '../src/matcher/path.js';
import {
	buildQueryString,
	parseQueryString,
	rawUrlDecode,
	rawUrlEncode,
	toLower,
	toPhpBytes,
	type QueryTree,
} from '../src/matcher/php.js';
import { missingParams } from '../src/matcher/query.js';

let nextId = 1;

/** A rule as the WordPress plugin would send it, with Redirection's usual defaults. */
function rule(fields: Partial<RedirectRule> & Pick<RedirectRule, 'source' | 'target'>): RedirectRule {
	const regex = fields.regex ?? false;
	return {
		id: nextId++,
		key: regex ? 'regex' : lookupKey(fields.source),
		status: 301,
		regex,
		ignoreCase: false,
		ignoreTrailing: true,
		query: 'exact',
		...fields,
	};
}

function locationFor(rules: RedirectRule[], url: string, forwardQueryOnMiss = false): string | null {
	return matchRule(compileRules(rules), url, { forwardQueryOnMiss })?.location ?? null;
}

describe('paths', () => {
	test('a trailing slash is ignored when the rule says so', () => {
		const rules = [rule({ source: '/old-blog/', target: '/blog/' })];
		expect(locationFor(rules, '/old-blog')).toBe('/blog/');
		expect(locationFor(rules, '/old-blog/')).toBe('/blog/');
	});

	test('a trailing slash counts when the rule says so', () => {
		const rules = [rule({ source: '/old-blog/', target: '/blog/', ignoreTrailing: false })];
		expect(locationFor(rules, '/old-blog/')).toBe('/blog/');
		expect(locationFor(rules, '/old-blog')).toBeNull();
	});

	test('case counts unless the rule ignores it', () => {
		expect(locationFor([rule({ source: '/About-Us', target: '/about/' })], '/about-us')).toBeNull();
		expect(locationFor([rule({ source: '/About-Us', target: '/about/', ignoreCase: true })], '/about-us')).toBe(
			'/about/',
		);
	});

	test('a non-ASCII source matches the escaped request', () => {
		const rules = [rule({ source: '/café/', target: '/cafe/' })];
		expect(locationFor(rules, '/caf%C3%A9/')).toBe('/cafe/');
	});

	test('a source with scheme and host matches on its path', () => {
		const rules = [rule({ source: 'https://example.com/old-page', target: '/new-page' })];
		expect(locationFor(rules, '/old-page')).toBe('/new-page');
	});

	test('an exactorder rule, which Redirection keys with its query, is found', () => {
		const r = rule({ source: '/promo?id=7&src=ad', target: '/offers/', query: 'exactorder' });
		r.key = '/promo?id=7&src=ad';
		expect(locationFor([r], '/promo?id=7&src=ad')).toBe('/offers/');
	});

	test('a rule saved before Redirection 4.0, keyed with its query, is still found', () => {
		const old = rule({ source: '/promo?id=7', target: '/offers/' });
		old.key = '/promo?id=7';
		expect(locationFor([old], '/promo?id=7')).toBe('/offers/');
	});

	test('an escaped "\\?" in a source still starts its query', () => {
		const rules = [rule({ source: '/esc\\?x=1', target: '/escaped/' })];
		expect(locationFor(rules, '/esc?x=1')).toBe('/escaped/');
		expect(locationFor(rules, '/esc')).toBeNull();
	});

	test('the root, and a URL with no path, have the key "/"', () => {
		expect(lookupKey('/')).toBe('/');
		expect(lookupKey('?x=1')).toBe('/');
		expect(lookupKey('https://example.com')).toBe('/');
	});
});

describe('order and result', () => {
	test('the first rule in order wins', () => {
		const rules = [rule({ source: '/a', target: '/first' }), rule({ source: '/a/', target: '/second' })];
		expect(locationFor(rules, '/a')).toBe('/first');
	});

	test('the status and the rule come back with the location', () => {
		const r = rule({ source: '/moved', target: '/here', status: 308 });
		expect(matchRule(compileRules([r]), '/moved')).toEqual({ location: '/here', status: 308, ruleId: r.id });
	});

	test('a regex rule is tried in its place in the order', () => {
		const rules = [
			rule({ source: '^/docs/(.*)$', target: '/manual/$1', regex: true }),
			rule({ source: '/docs/start', target: '/getting-started' }),
		];
		expect(locationFor(rules, '/docs/start')).toBe('/manual/start');
	});

	test('no rules, or an empty URL, give no redirect', () => {
		expect(matchRule(compileRules([]), '/anything')).toBeNull();
		expect(matchRule(compileRules([rule({ source: '/a', target: '/b' })]), '')).toBeNull();
	});
});

describe('query strings', () => {
	test('an exact query must match in full, in any order', () => {
		const rules = [rule({ source: '/search?q=shoes&page=2', target: '/shoes/' })];
		expect(locationFor(rules, '/search?page=2&q=shoes')).toBe('/shoes/');
		expect(locationFor(rules, '/search?q=shoes')).toBeNull();
		expect(locationFor(rules, '/search?q=shoes&page=2&sort=new')).toBeNull();
	});

	test('exactorder matches like exact, as in Redirection 5', () => {
		const rules = [rule({ source: '/search?q=shoes&page=2', target: '/shoes/', query: 'exactorder' })];
		expect(locationFor(rules, '/search?page=2&q=shoes')).toBe('/shoes/');
	});

	test('a rule without a query only matches a request without one, by default', () => {
		const rules = [rule({ source: '/old-page', target: '/new-page' })];
		expect(locationFor(rules, '/old-page?utm_source=mail')).toBeNull();
	});

	test('"ignore" drops the request’s parameters', () => {
		const rules = [rule({ source: '/old-page', target: '/new-page', query: 'ignore' })];
		expect(locationFor(rules, '/old-page?utm_source=mail')).toBe('/new-page');
	});

	test('"pass" adds the request’s parameters the target doesn’t set', () => {
		const rules = [rule({ source: '/old-page', target: '/new-page?ref=site', query: 'pass' })];
		expect(locationFor(rules, '/old-page?utm_source=mail&ref=other')).toBe('/new-page?ref=site&utm_source=mail');
	});

	test('"pass" keeps a value-less parameter without "="', () => {
		const rules = [rule({ source: '/old-page', target: '/new-page', query: 'pass' })];
		expect(locationFor(rules, '/old-page?preview')).toBe('/new-page?preview');
	});

	test('"pass" puts the parameters before the target’s fragment', () => {
		const rules = [rule({ source: '/old-page', target: '/new-page#top', query: 'pass' })];
		expect(locationFor(rules, '/old-page?a=1')).toBe('/new-page?a=1#top');
	});

	test('parameter names are found without case, but an exact match also checks their case', () => {
		// Redirection's quirk: get_query_same() compares names without case,
		// get_query_diff() with case. Only "ignore" and "pass" rules skip the second.
		expect(locationFor([rule({ source: '/p?Color=Red', target: '/red' })], '/p?color=Red')).toBeNull();
		expect(locationFor([rule({ source: '/p?Color=Red', target: '/red', query: 'ignore' })], '/p?color=Red')).toBe(
			'/red',
		);
	});

	test('values compare with case unless the rule ignores it', () => {
		expect(locationFor([rule({ source: '/p?color=Red', target: '/red' })], '/p?color=red')).toBeNull();
		expect(locationFor([rule({ source: '/p?color=Red', target: '/red', ignoreCase: true })], '/p?color=red')).toBe(
			'/red',
		);
	});

	test('nested parameters match as parse_str reads them', () => {
		const rules = [rule({ source: '/filter?tag[]=a&tag[]=b', target: '/tags/a-b' })];
		expect(locationFor(rules, '/filter?tag%5B%5D=a&tag%5B%5D=b')).toBe('/tags/a-b');
		expect(locationFor(rules, '/filter?tag[]=a')).toBeNull();
	});

	test('a parameter without "=" differs from one with an empty value', () => {
		const rules = [rule({ source: '/p?draft', target: '/drafts' })];
		expect(locationFor(rules, '/p?draft')).toBe('/drafts');
		expect(locationFor(rules, '/p?draft=')).toBeNull();
	});

	test('a query that parses to nothing is compared as written', () => {
		const rules = [rule({ source: '/odd?=x', target: '/even' })];
		expect(locationFor(rules, '/odd?=x')).toBe('/even');
		expect(locationFor(rules, '/odd?=y')).toBeNull();
	});

	test('a parameter parse_str renames is matched by its name as written', () => {
		const rules = [rule({ source: '/dot?a.b=1', target: '/dotted/' })];
		expect(locationFor(rules, '/dot?a.b=1')).toBe('/dotted/');
		expect(locationFor(rules, '/dot?a_b=1')).toBeNull();
		expect(locationFor([rule({ source: '/p', target: '/t', query: 'pass' })], '/p?a.b')).toBe('/t?a.b');
	});

	test('list entries count on from the largest number key, wherever the named ones are', () => {
		const rules = [rule({ source: '/list?a[x]=1&a[]=2', target: '/list/' })];
		expect(locationFor(rules, '/list?a[]=2&a[x]=1')).toBe('/list/');
		expect(locationFor(rules, '/list?a[x]=1&a[0]=2')).toBe('/list/');
	});

	test('a parameter with nothing before its brackets is dropped', () => {
		const rules = [rule({ source: '/bad?[a]=1&b=2', target: '/bad/' })];
		expect(locationFor(rules, '/bad?b=2')).toBe('/bad/');
		expect(locationFor(rules, '/bad?[a]=1')).toBeNull();
	});

	test('a query nested more than ten levels deep never matches, as in Redirection', () => {
		const deep = '/deep?a[1][2][3][4][5][6][7][8][9][10][11][12]=x';
		const rules = [rule({ source: deep, target: '/deep-target/' })];
		expect(locationFor(rules, deep)).toBeNull();
		expect(locationFor(rules, '/deep')).toBeNull();
	});
});

describe('forwardQueryOnMiss', () => {
	test('is off by default', () => {
		const rules = [rule({ source: '/old-page', target: '/new-page' })];
		expect(matchRule(compileRules(rules), '/old-page?utm_source=mail')).toBeNull();
	});

	test('when on, an unmatched query still redirects and is carried to the target', () => {
		const rules = [rule({ source: '/old-page', target: '/new-page' })];
		expect(locationFor(rules, '/old-page?utm_source=mail&utm_medium=email', true)).toBe(
			'/new-page?utm_source=mail&utm_medium=email',
		);
	});

	test('values keep their escaping, and the target’s own parameters win', () => {
		const rules = [rule({ source: '/old-page', target: '/new-page?lang=en' })];
		expect(locationFor(rules, '/old-page?q=a%20b&lang=fr', true)).toBe('/new-page?lang=en&q=a+b');
	});

	test('the parameters a source names must be present, and are not forwarded', () => {
		const rules = [rule({ source: '/item?id=4', target: '/products/4' })];
		expect(locationFor(rules, '/item?id=4&ref=feed', true)).toBe('/products/4?ref=feed');
		expect(locationFor(rules, '/item?ref=feed', true)).toBeNull();
	});

	test('a rule for the query as given wins over one for the bare path, whatever the order', () => {
		const rules = [
			rule({ source: '/item', target: '/catalog' }),
			rule({ source: '/item?id=4', target: '/products/4' }),
		];
		expect(locationFor(rules, '/item?id=4', true)).toBe('/products/4');
	});

	test('an anchored regex rule matches on the path, and the query is carried over', () => {
		const rules = [rule({ source: '^/old/(\\w+)$', target: '/new/$1', regex: true })];
		expect(locationFor(rules, '/old/page?utm_source=mail', true)).toBe('/new/page?utm_source=mail');
	});

	test('the path still has to match', () => {
		const rules = [rule({ source: '/old-page', target: '/new-page' })];
		expect(locationFor(rules, '/other-page?a=1', true)).toBeNull();
	});

	test('a regex rule that can’t compile still never matches', () => {
		const rules = [rule({ source: '/x(?<!', target: '/never', regex: true })];
		expect(locationFor(rules, '/x?keep=1', true)).toBeNull();
	});

	test('a target that is empty after replacement still gives no redirect', () => {
		const rules = [rule({ source: '^/x$', target: '$1', regex: true })];
		expect(locationFor(rules, '/x?keep=1', true)).toBeNull();
	});
});

describe('regex rules', () => {
	test('groups fill the target, and the rest of the request stays', () => {
		const rules = [rule({ source: '/blog/(\\d{4})/', target: '/archive/$1/', regex: true })];
		expect(locationFor(rules, '/blog/2021/hello')).toBe('/archive/2021/hello');
	});

	test('PHP’s \\1 and ${1} work, and a missing group is empty', () => {
		const rules = [rule({ source: '^/a/(\\w+)/(\\w+)?$', target: '/b/\\1-${2}-$3', regex: true })];
		expect(locationFor(rules, '/a/x/')).toBe('/b/x--');
	});

	test('a case-insensitive regex rule ignores case', () => {
		const rules = [rule({ source: '^/News/(.*)', target: '/press/$1', regex: true, ignoreCase: true })];
		expect(locationFor(rules, '/news/today')).toBe('/press/today');
	});

	test('a pattern JavaScript can’t compile never matches, and is reported', () => {
		const bad = rule({ source: '^/x(?<!', target: '/y', regex: true });
		const warnings: number[] = [];
		const index = compileRules([bad], { onWarning: (_message, id) => warnings.push(id) });
		expect(matchRule(index, '/x')).toBeNull();
		expect(index.uncompilable).toEqual([bad.id]);
		expect(warnings).toEqual([bad.id]);
	});

	test('a relative target can’t become a link to another site', () => {
		const rules = [rule({ source: '^/go(.*)$', target: '/$1', regex: true })];
		expect(locationFor(rules, '/go//evil.example/path')).toBe('/evil.example/path');
		expect(locationFor(rules, '/go/%5Cevil.example')).toBe('/evil.example');
	});

	test('"ignore case" only folds ASCII letters, as PCRE does without UTF-8 mode', () => {
		const rules = [rule({ source: '^/café/(.*)', target: '/cafe/$1', regex: true, ignoreCase: true })];
		expect(locationFor(rules, '/CAFé/menu')).toBe('/cafe/menu');
		expect(locationFor(rules, '/CAF%C3%89/menu')).toBeNull();
	});

	test('non-ASCII captures come through whole', () => {
		const rules = [rule({ source: '^/old/(.*)$', target: '/new/$1', regex: true })];
		expect(locationFor(rules, '/old/caf%C3%A9')).toBe('/new/caf%C3%A9');
	});

	test('an absolute target is left alone', () => {
		const rules = [rule({ source: '^/ext/(.*)$', target: 'https://example.org/$1', regex: true })];
		expect(locationFor(rules, '/ext/page')).toBe('https://example.org/page');
	});

	test('spaces in the result are escaped, as %20 in the path and + in the query', () => {
		const rules = [rule({ source: '^/x(.*)$', target: '$1', regex: true })];
		expect(locationFor(rules, '/xa b?c d')).toBe('a%20b?c+d');
	});

	test('a target that is empty after replacement gives no redirect', () => {
		const rules = [rule({ source: '^/x(.*)$', target: '$1', regex: true })];
		expect(locationFor(rules, '/x')).toBeNull();
	});
});

describe('the location', () => {
	test('is cleaned as wp_redirect() cleans it', () => {
		expect(sanitizeLocation('/a b')).toBe('/a%20b');
		expect(sanitizeLocation('/caf\u00e9')).toBe('/caf%C3%A9');
		expect(sanitizeLocation('/x"<y>')).toBe('/xy');
		// Removal repeats until no escaped line break is left, as _deep_replace() does.
		expect(sanitizeLocation('/a%0D%0Ab%0%0dd')).toBe('/ab');
	});

	// Expected values from Redirection 5.10.1 in the parity harness.
	test('a target that cleans to nothing still redirects, with an empty location', () => {
		// wp_redirect() checks for an empty location before it cleans it.
		const rules = [rule({ source: '/cleaned', target: '"<>"', query: 'pass' })];
		expect(matchRule(compileRules(rules), '/cleaned')).toMatchObject({ status: 301, location: '' });
		expect(locationFor(rules, '/cleaned?a=1')).toBe('?a=1');
	});

	test('a target of "0" gives no redirect, since PHP counts "0" as empty', () => {
		const rules = [rule({ source: '/zero', target: '0', query: 'pass' })];
		expect(matchRule(compileRules(rules), '/zero')).toBeNull();
		expect(locationFor(rules, '/zero?a=1')).toBe('0?a=1');

		const regex = [rule({ source: '^/x(.*)$', target: '$1', regex: true })];
		expect(matchRule(compileRules(regex), '/x0')).toBeNull();
		expect(locationFor(regex, '/x0?a=1')).toBe('0?a=1');
	});

	test('an empty target gives no redirect', () => {
		const rules = [rule({ source: '/blank', target: '' })];
		expect(locationFor(rules, '/blank')).toBeNull();
		expect(locationFor(rules, '/blank?x=1', true)).toBeNull();
	});
});

describe('hasRule', () => {
	test('tells whether a URL redirects', () => {
		const index = compileRules([rule({ source: '/fr/ancienne-page', target: '/fr/nouvelle-page' })]);
		expect(hasRule(index, '/fr/ancienne-page')).toBe(true);
		expect(hasRule(index, '/fr/nouvelle-page')).toBe(false);
	});
});

// Expected values from PHP 8.3's own parse_str() and http_build_query().
describe('PHP functions', () => {
	test('parse_str() numbers list entries after the named ones, in order', () => {
		const tree = parseQueryString('a[x]=1&a[]=2&a[]=3');
		expect(tree.get('a')).toEqual(
			new Map([
				['x', '1'],
				['0', '2'],
				['1', '3'],
			]),
		);
	});

	test('parse_str() drops a name that is only brackets', () => {
		expect(parseQueryString('[a]=1&b=2')).toEqual(new Map([['b', '2']]));
	});

	test('http_build_query() leaves out an empty nested value', () => {
		const tree: QueryTree = new Map<string, QueryTree | string>([
			['a', new Map()],
			['b', '1'],
		]);
		expect(buildQueryString(tree)).toBe('b=1');
	});

	test('a lone surrogate outside the escaped-byte range, which PHP never produces, is encoded as U+FFFD', () => {
		expect(rawUrlEncode('\uD800')).toBe('%EF%BF%BD');
		expect(rawUrlEncode('a\uDFFFb')).toBe('a%EF%BF%BDb');
	});

	test('characters outside the Basic Multilingual Plane are four bytes, whatever their low surrogate', () => {
		expect(rawUrlEncode('\u{1F600}')).toBe('%F0%9F%98%80');
		expect(rawUrlEncode('\u{10080}')).toBe('%F0%90%82%80');
		expect(rawUrlDecode('%F0%90%82%80')).toBe('\u{10080}');
		expect(toPhpBytes('\u{10080}')).toEqual([0xf0, 0x90, 0x82, 0x80]);
	});
});

// Expected values from Redirection 5.10.1's Red_Url_Query::get_query_diff(), called directly.
describe('missingParams', () => {
	/** `{ k1: { k2: … { kN: value } } }` */
	function nested(levels: number, value: string): QueryTree {
		let tree: QueryTree = new Map([[`k${String(levels)}`, value]]);
		for (let level = levels - 1; level >= 1; level--) {
			tree = new Map([[`k${String(level)}`, tree]]);
		}
		return tree;
	}

	test('reports a nested value down to the key that differs', () => {
		const from: QueryTree = new Map([
			[
				'a',
				new Map([
					['b', '1'],
					['c', '2'],
				]),
			],
		]);
		const to: QueryTree = new Map([
			[
				'a',
				new Map([
					['b', '1'],
					['c', '3'],
				]),
			],
		]);
		expect(missingParams(from, to)).toEqual(new Map([['a', new Map([['c', '2']])]]));
		expect(missingParams(from, from)).toEqual(new Map());
	});

	test('compares ten levels deep, and nothing deeper', () => {
		const ten = new Map([['a', nested(10, 'x')]]);
		expect(missingParams(ten, new Map([['a', nested(10, 'y')]]))).toEqual(ten);
		expect(missingParams(new Map([['a', nested(12, 'x')]]), new Map([['a', nested(12, 'y')]]))).toEqual(new Map());
	});
});

// Bytes that aren't part of valid UTF-8, such as the 0xE9 of an old Latin-1 link. Expected values
// from PHP 8.3 in wp-env (rawurldecode(), rawurlencode(), mb_strtolower()) and from Redirection
// 5.10.1 in the parity harness.
describe('bytes that are not UTF-8', () => {
	test('rawurldecode() keeps each byte, and rawurlencode() gives it back', () => {
		expect(rawUrlDecode('%FF%41')).toBe('\uDCFFA');
		expect(rawUrlEncode(rawUrlDecode('%FF%41'))).toBe('%FFA');
		expect(rawUrlEncode(rawUrlDecode('/caf%E9'))).toBe('%2Fcaf%E9');
		expect(toPhpBytes(rawUrlDecode('/x%E2%9C'))).toEqual([0x2f, 0x78, 0xe2, 0x9c]);
	});

	test('valid UTF-8 next to an invalid byte still decodes', () => {
		expect(rawUrlDecode('/x%E9%C3%A9')).toBe('/x\uDCE9\u00e9');
	});

	test('decoding twice joins bytes from both rounds, as PHP does', () => {
		expect(rawUrlDecode(rawUrlDecode('/caf%C3%25A9'))).toBe('/caf\u00e9');
		expect(rawUrlDecode(rawUrlDecode('/caf%25E9'))).toBe('/caf\uDCE9');
	});

	test.each([
		['/CAF%C9', '/caf?'],
		['/caf%E9', '/caf?'],
		['/raw%FF%41', '/raw?a'],
		['/x%E2%9C', '/x?'],
		['/x%E2%9CZ', '/x?z'],
		['/x%F0%9F%98', '/x?'],
		['/x%C3%28', '/x?('],
		['/x%ED%A0%80', '/x???'],
		['/x%C0%AF', '/x??'],
		['/x%80%80', '/x??'],
		['/x%F4%90%80%80', '/x????'],
		['/X%E0%80%80', '/x???'],
		['/X%E0%A0%80', '/x\u0800'],
		['/X%E9%C3%89', '/x?\u00e9'],
	])('mb_strtolower() of %s gives %s: one "?" for each invalid part', (url, lower) => {
		expect(toLower(rawUrlDecode(url))).toBe(lower);
	});

	test('a rule with an escape matches the same bytes however they are written', () => {
		const rules = [rule({ source: '/caf%E9', target: '/cafe/' })];
		expect(locationFor(rules, '/caf%E9')).toBe('/cafe/');
		expect(locationFor(rules, '/caf%e9')).toBe('/cafe/');
		expect(locationFor(rules, '/caf%25E9')).toBe('/cafe/');
		expect(locationFor(rules, '/caf%C3%A9')).toBeNull();
	});

	test('"ignore case" folds an invalid byte to "?", which then starts a query', () => {
		// mb_strtolower() turns /CAF\xC9/menu into /caf?/menu, so with "ignore case" the rule's
		// own URL has a query that an exact rule doesn't expect.
		const exact = rule({ source: '/CAF%C9/menu', target: '/menu/' });
		expect(locationFor([exact], '/CAF%C9/menu')).toBe('/menu/');
		expect(locationFor([{ ...exact, ignoreCase: true }], '/CAF%C9/menu')).toBeNull();
		expect(locationFor([{ ...exact, ignoreCase: true, query: 'ignore' }], '/CAF%C9/menu')).toBe('/menu/');
	});

	test('"ignore case" leaves invalid bytes apart in the lookup key', () => {
		const rules = [rule({ source: '/caf%E9', target: '/cafe/', ignoreCase: true })];
		expect(locationFor(rules, '/CAF%E9')).toBe('/cafe/');
		// Both paths lower to /caf?, but the keys are /caf%e9 and /caf%c9, so Redirection never
		// fetches the rule for the second.
		expect(locationFor(rules, '/CAF%C9')).toBeNull();
	});

	test('a regex matches and captures invalid bytes; WordPress drops them from the location', () => {
		const raw = [rule({ source: '^/raw(.*)$', target: '/r$1', regex: true })];
		expect(locationFor(raw, '/raw%FF%41')).toBe('/rA');
		expect(locationFor(raw, '/raw%FF%41?a=%E9')).toBe('/rA?a=%E9');

		const latin = [rule({ source: '^/caf%E9/(.*)', target: '/cafe/$1', regex: true, ignoreCase: true })];
		expect(locationFor(latin, '/CAF%E9/x')).toBe('/cafe/x');
		expect(locationFor(latin, '/caf%C3%A9/x')).toBeNull();

		const whole = [rule({ source: '^/x(.*)$', target: '$1', regex: true })];
		expect(matchRule(compileRules(whole), '/x%E2%9C')).toMatchObject({ location: '' });
	});

	test('wp_sanitize_redirect() escapes valid UTF-8 and removes invalid bytes', () => {
		expect(sanitizeLocation('/a\uDCFFb')).toBe('/ab');
		expect(sanitizeLocation('/caf\u00e9\uDCE9/\u{1F600}')).toBe('/caf%C3%A9/%F0%9F%98%80');
	});
});
