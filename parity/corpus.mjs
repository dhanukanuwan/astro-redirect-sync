// Parity corpus: synthetic rules and request URLs, covering every flag
// combination, each query mode, regex groups, escaped and non-ASCII paths,
// escapes that aren't UTF-8 (old Latin-1 links such as /caf%E9), and nested
// query parameters. Invented paths only.

const QUERY_MODES = ['exact', 'exactorder', 'ignore', 'pass'];

const PLAIN_SOURCES = [
	['/', '/home/'],
	['/a', '/target/'],
	['/a/', '/target'],
	['/About-Us', '/about/'],
	['/café/', '/cafe/'],
	['/caf%C3%A9/menu', '/menu/'],
	['/a b', '/space/'],
	['/a+b', '/plus/'],
	['https://example.com/hosted/page', '/local/page'],
	['/search?q=shoes&page=2', '/shoes/'],
	['/p?Color=Red', '/red?ref=site'],
	['/p?draft', '/drafts#top'],
	['/p?draft=', '/empty/'],
	['/filter?tag[]=a&tag[]=b', '/tags/a-b'],
	['/n?a[b]=1&a[c]=2', '/nested/'],
	['/odd?=x', '/even'],
	['/dot?a.b=1', '/dotted/'],
	['/esc\\?x=1', '/escaped/'],
	['/item?id=4', 'https://example.org/products/4'],
	['/enc?q=a%20b', '/encoded/'],
	['/old-page', '/new-page?lang=en'],
	['/deep/path/to/page/', '/flat/'],
	['/blank', ''],
	['/deep?a[1][2][3][4][5][6][7][8][9][10][11][12]=x', '/deep-target/'],
	['/list?a[x]=1&a[]=2', '/list/'],
	['/bad?[a]=1&b=2', '/bad/'],
	['/raw%FF%41', '/raw/'],
	['/caf%E9', '/cafe-latin1/'],
	['/CAF%C9/menu', '/menu-latin1/'],
	['/q?name=caf%E9', '/q-latin1/'],
	['/zero', '0'],
	['/cleaned', '"<>"'],
];

const REGEX_SOURCES = [
	['^/blog/(\\d{4})/', '/archive/$1/'],
	['^/a/(\\w+)/(\\w+)?$', '/b/\\1-${2}-$3'],
	['^/News/(.*)', '/press/$1'],
	['^/go(.*)$', '/$1'],
	['^/ext/(.*)$', 'https://example.org/$1'],
	['(.*)\\.html$', '$1/'],
	['^/q/(.*)\\?id=(\\d+)', '/r/$2/$1'],
	['^/café/(.*)', '/cafe/$1'],
	['/x(?<!', '/never'],
	['^/swap/(\\w+)/(\\w+)$', '/swap/$2/$1?from=rule'],
	['^/x(.*)$', '$1'],
	['^/raw(.*)$', '/r$1'],
	['^/caf%E9/(.*)', '/cafe/$1'],
];

// Each line groups the URLs that test one behaviour, so Prettier leaves this list as written.
// prettier-ignore
export const URLS = [
	'/', '/a', '/a/', '/A', '/a?x=1', '/a/?x=1',
	'/About-Us', '/about-us', '/ABOUT-US/',
	'/caf%C3%A9/', '/café/', '/CAF%C3%89/', '/caf%C3%A9/menu', '/café/menu/', '/caf%c3%a9/MENU',
	'/a%20b', '/a+b', '/a b', '/a%2Bb',
	'/hosted/page', '/hosted/page/',
	'/search?q=shoes&page=2', '/search?page=2&q=shoes', '/search?q=shoes', '/search?q=shoes&page=2&sort=new',
	'/search?Q=shoes&page=2', '/search?q=SHOES&page=2',
	'/p?Color=Red', '/p?color=Red', '/p?color=red', '/p?Color=Red&utm_source=mail',
	'/p?draft', '/p?draft=', '/p?draft=1', '/p',
	'/filter?tag[]=a&tag[]=b', '/filter?tag%5B%5D=a&tag%5B%5D=b', '/filter?tag[]=a', '/filter?tag[]=b&tag[]=a',
	'/n?a[b]=1&a[c]=2', '/n?a[c]=2&a[b]=1', '/n?a[b]=1',
	'/odd?=x', '/odd?=y', '/odd',
	'/dot?a.b=1', '/dot?a_b=1',
	'/esc?x=1', '/esc', '/esc\\?x=1',
	'/item?id=4', '/item?id=4&ref=feed', '/item?ref=feed',
	'/enc?q=a%20b', '/enc?q=a+b', '/enc?q=a b',
	'/old-page', '/old-page/', '/old-page?utm_source=mail&utm_medium=email', '/old-page?lang=fr', '/old-page?preview',
	'/old-page#frag', '/deep/path/to/page', '/deep/path/to/page/',
	'/blog/2021/hello', '/blog/2021/', '/blog/21/',
	'/a/x/', '/a/x/y', '/a//',
	'/News/today', '/news/today', '/NEWS/Today?x=1',
	'/go//evil.example/path', '/go/%5Cevil.example', '/go/fine', '/go', '/go/%09/evil.example',
	'/ext/page', '/ext/a%20b',
	'/page.html', '/dir/page.html?x=1',
	'/q/term?id=12', '/q/term?id=x',
	'/café/x', '/caf%C3%A9/y',
	'/x', '/swap/one/two', '/swap/one/two?keep=1',
	'/old-page?utm_source=a%26b', '/old-page?q=%E2%9C%93',
	'/blank', '/blank?x=1',
	'/deep?a[1][2][3][4][5][6][7][8][9][10][11][12]=x', '/deep?a[1][2][3][4][5][6][7][8][9][10][11][12]=y',
	'/deep?a[1][2][3][4][5][6][7][8][9][10][11]=x', '/deep',
	'/list?a[x]=1&a[]=2', '/list?a[]=2&a[x]=1', '/list?a[x]=1&a[0]=2',
	'/bad?[a]=1&b=2', '/bad?b=2', '/bad?[a]=1',
	'/x?keep=1', '/xy?keep=1', '/xa b?c d',
	'/raw%FF%41', '/caf%C3',
	'/raw%ff%41', '/raw%FF%61', '/RAW%FF%41', '/raw%FF%41/', '/raw%FF%41?a=%E9',
	'/caf%E9', '/CAF%C9', '/caf%e9', '/Caf%E9/', '/caf%C9', '/caf%E9?x=1', '/caf%3F',
	'/caf%E9/menu', '/CAF%C9/menu', '/caf%E9/x', '/CAF%E9/x', '/caf%25E9', '/caf%C3%25A9',
	'/x%E2%9C', '/x%E2%9CZ', '/x%ED%A0%80', '/x%C0%AF', '/x%F4%90%80%80',
	'/q?name=caf%E9', '/q?name=CAF%C9', '/q?name=caf%3F', '/q?name=caf%C3%A9', '/q?NAME=caf%E9',
	'/zero', '/zero?a=1', '/cleaned', '/cleaned?a=1', '/x0', '/x0?a=1',
];

/** Every rule on its own, plus a few sets that test order. */
export function buildCorpus() {
	let id = 1;
	const sets = [];

	const rule = (source, target, flags, code = 301) => ({ id: id++, source, target, code, flags });

	for (const [source, target] of PLAIN_SOURCES) {
		for (const flag_case of [false, true]) {
			for (const flag_trailing of [false, true]) {
				for (const flag_query of QUERY_MODES) {
					sets.push({ rules: [rule(source, target, { flag_regex: false, flag_case, flag_trailing, flag_query })] });
				}
			}
		}
	}

	for (const [source, target] of REGEX_SOURCES) {
		for (const flag_case of [false, true]) {
			for (const flag_query of ['exact', 'pass']) {
				sets.push({ rules: [rule(source, target, { flag_regex: true, flag_case, flag_trailing: true, flag_query })] });
			}
		}
	}

	const defaults = { flag_regex: false, flag_case: true, flag_trailing: true, flag_query: 'exact' };
	sets.push({
		rules: [
			rule('/a', '/first', defaults, 302),
			rule('/a/', '/second', defaults, 307),
			rule('^/a', '/regex', { ...defaults, flag_regex: true }),
		],
	});
	sets.push({
		rules: [
			rule('^/docs/(.*)$', '/manual/$1', { ...defaults, flag_regex: true }),
			rule('/docs/start', '/getting-started', defaults),
		],
	});
	sets.push({
		rules: [
			rule('/item', '/catalog', { ...defaults, flag_query: 'ignore' }),
			rule('/item?id=4', '/products/4', defaults),
		],
	});

	return { sets, urls: URLS };
}
