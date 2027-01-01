/**
 * An invented rule set and the requests to try on it, with the mix a large marketing site
 * collects over years of moved and renamed pages: mostly exact paths, some with a query string,
 * and a few regular expressions. Paths are made from a list of common words; targets use the
 * reserved example domains.
 *
 * The rules are what the plugin's rules endpoint sends (contract/rules.json describes the fields),
 * in Redirection's order. Every request says which rule it should match, or that it should match
 * none, so the benchmark can check the matcher's answers before it times them.
 */
import { createHash } from 'node:crypto';
import { createRandom } from './random.mjs';

/** Share of each kind of rule, in percent. */
export const RULE_MIX = { exact: 88, query: 10, regex: 2 };

/** Share of each kind of request, in percent: most requests are for pages that aren't redirected. */
export const REQUEST_MIX = { miss: 70, exact: 22, query: 4, regex: 4 };

/** How a query rule treats the query string, by weight. */
const QUERY_MODES = { exact: 4, ignore: 3, pass: 2, exactorder: 1 };

const STATUSES = { 301: 85, 302: 10, 307: 3, 308: 2 };

const SECTIONS = [
	'blog',
	'news',
	'products',
	'services',
	'solutions',
	'industries',
	'resources',
	'guides',
	'case-studies',
	'events',
	'careers',
	'about',
	'support',
	'press',
	'partners',
	'webinars',
	'downloads',
	'pricing',
];

const WORDS = [
	'cloud',
	'data',
	'team',
	'guide',
	'report',
	'launch',
	'update',
	'product',
	'design',
	'growth',
	'summer',
	'winter',
	'spring',
	'autumn',
	'annual',
	'customer',
	'story',
	'platform',
	'security',
	'mobile',
	'green',
	'energy',
	'travel',
	'health',
	'finance',
	'retail',
	'service',
	'partner',
	'award',
	'event',
	'webinar',
	'checklist',
	'toolkit',
	'overview',
	'introduction',
	'success',
	'strategy',
	'market',
	'digital',
	'future',
	'local',
	'global',
	'smart',
	'simple',
	'fast',
	'secure',
	'open',
	'new',
	'best',
	'top',
	'how',
	'why',
	'what',
	'ways',
	'tips',
	'ideas',
	'trends',
	'insights',
	'review',
	'office',
];

const HOSTS = ['https://www.example.com', 'https://shop.example.org', 'https://help.example.net'];

/** Regex rules all start with this, and nothing else does, so no other request can match them. */
const REGEX_PREFIX = 'legacy-';

/** The lookup key Redirection files a plain path under: lower case, without a trailing slash. */
export function pathKey(path) {
	const key = path.toLowerCase().replace(/\/$/, '');
	return key === '' ? '/' : key;
}

function slug(random, { digits = true } = {}) {
	const words = Array.from({ length: random.int(2, 5) }, () => random.pick(WORDS));
	if (digits && random.chance(0.15)) {
		words.push(String(random.int(2, 2030)));
	}
	return words.join('-');
}

/** A page's path, such as `/blog/2019/annual-growth-report`, without a trailing slash. */
function pagePath(random) {
	const depth = Number(random.weighted({ 1: 2, 2: 5, 3: 2 }));
	const segments = [random.pick(SECTIONS)];
	if (depth === 3) {
		segments.push(random.chance(0.5) ? String(random.int(2010, 2026)) : random.pick(WORDS));
	}
	if (depth > 1) {
		segments.push(slug(random));
	}
	return `/${segments.join('/')}`;
}

function target(random) {
	const path = `${pagePath(random)}/`;
	return random.chance(0.3) ? random.pick(HOSTS) + path : path;
}

function status(random) {
	return Number(random.weighted(STATUSES));
}

function capitalize(path) {
	return path.replace(/\/([a-z])/g, (_, letter) => `/${letter.toUpperCase()}`);
}

function toggleTrailingSlash(path) {
	return path.endsWith('/') ? path.slice(0, -1) : `${path}/`;
}

/**
 * The patterns regex rules use, each with a request that matches it. `p` is the rule's own prefix,
 * which no other rule shares.
 */
const REGEX_TEMPLATES = [
	{
		source: (p) => `^/${p}/(\\d{4})/(\\d{2})/([a-z0-9-]+)/?$`,
		target: (section) => `/${section}/$3/`,
		example: (p, random) =>
			`/${p}/${String(random.int(2008, 2026))}/${String(random.int(1, 12)).padStart(2, '0')}/${slug(random)}/`,
	},
	{
		source: (p) => `^/${p}/(.*)$`,
		target: (section) => `/${section}/$1`,
		example: (p, random) => `/${p}${pagePath(random)}`,
	},
	{
		source: (p) => `^/${p}/category/([a-z-]+)/?$`,
		target: (section) => `/${section}/topics/$1/`,
		example: (p, random) => `/${p}/category/${slug(random, { digits: false })}/`,
	},
	{
		source: (p) => `^/${p}-(\\d+)\\.html$`,
		target: (section) => `/${section}/item-$1/`,
		example: (p, random) => `/${p}-${String(random.int(1, 99999))}.html`,
	},
];

/**
 * @typedef {object} RuleSet
 * @property {object[]} rules The rules, in Redirection's order, with IDs from 1.
 * @property {Map<number, (random: ReturnType<typeof createRandom>) => string>} regexExamples For
 *   each regex rule, a request it matches.
 */

/**
 * A rule set of `count` rules, the same for the same seed.
 *
 * @param {number} count
 * @param {number} seed
 * @returns {RuleSet}
 */
export function generateRules(count, seed) {
	const random = createRandom(seed);
	/** Every path a rule uses, by lookup key, so no two rules compete for a request. */
	const taken = new Set();
	const rules = [];
	const regexExamples = new Map();

	function freshPath() {
		for (;;) {
			const path = pagePath(random);
			if (!taken.has(pathKey(path))) {
				taken.add(pathKey(path));
				return path;
			}
		}
	}

	for (let id = 1; id <= count; id++) {
		const kind = random.weighted(RULE_MIX);
		const common = { id, target: target(random), status: status(random) };

		if (kind === 'exact') {
			const path = freshPath();
			const source = random.chance(0.05) ? capitalize(path) : path;
			rules.push({
				...common,
				source: random.chance(0.4) ? `${source}/` : source,
				key: pathKey(path),
				regex: false,
				ignoreCase: random.chance(0.9),
				ignoreTrailing: random.chance(0.9),
				query: 'exact',
			});
		} else if (kind === 'query') {
			const path = freshPath();
			const query = random.weighted(QUERY_MODES);
			// `ignore` and `pass` rules are for a path whatever its query; the others name a query.
			const parameters =
				query === 'ignore' || query === 'pass'
					? ''
					: random.chance(0.5)
						? `id=${String(random.int(1, 9999))}`
						: `category=${random.pick(WORDS)}&page=${String(random.int(2, 20))}`;
			const source = parameters === '' ? path : `${path}?${parameters}`;
			rules.push({
				...common,
				source,
				// Redirection files an `exactorder` rule under its path and query.
				key: query === 'exactorder' ? `${pathKey(path)}?${parameters}` : pathKey(path),
				regex: false,
				ignoreCase: true,
				ignoreTrailing: true,
				query,
			});
		} else {
			const template = random.pick(REGEX_TEMPLATES);
			const prefix = `${REGEX_PREFIX}${random.pick(WORDS)}-${String(id)}`;
			rules.push({
				...common,
				source: template.source(prefix),
				target: template.target(random.pick(SECTIONS)),
				key: 'regex',
				regex: true,
				ignoreCase: random.chance(0.7),
				ignoreTrailing: true,
				query: 'exact',
			});
			regexExamples.set(id, (r) => template.example(prefix, r));
		}
	}

	return { rules, regexExamples };
}

/**
 * `count` requests for a rule set, in the mix of `REQUEST_MIX`, the same for the same seed. Each
 * has the ID of the rule it should match (`ruleId`), or null for a page no rule redirects.
 *
 * @param {RuleSet} ruleSet
 * @param {number} count
 * @param {number} seed
 * @returns {{ url: string, kind: keyof typeof REQUEST_MIX, ruleId: number | null }[]}
 */
export function generateRequests({ rules, regexExamples }, count, seed) {
	const random = createRandom(seed);
	const byKind = { exact: [], query: [], regex: [] };
	for (const rule of rules) {
		byKind[rule.regex ? 'regex' : rule.query === 'exact' && !rule.source.includes('?') ? 'exact' : 'query'].push(rule);
	}
	const taken = new Set(rules.filter((rule) => !rule.regex).map((rule) => pathKey(rule.source.split('?')[0])));

	function miss() {
		if (random.chance(0.05)) {
			return '/';
		}
		for (;;) {
			const path = pagePath(random);
			if (!taken.has(pathKey(path))) {
				const page = random.chance(0.7) ? `${path}/` : path;
				return random.chance(0.15) ? `${page}?utm_source=${random.pick(WORDS)}&utm_medium=email` : page;
			}
		}
	}

	function exactHit(rule) {
		let url = rule.source;
		if (rule.ignoreTrailing && random.chance(0.5)) {
			url = toggleTrailingSlash(url);
		}
		return rule.ignoreCase && random.chance(0.2) ? url.toUpperCase() : url;
	}

	function queryHit(rule) {
		switch (rule.query) {
			case 'ignore':
				return `${rule.source}?ref=${random.pick(WORDS)}`;
			case 'pass':
				return `${rule.source}?page=${String(random.int(2, 20))}`;
			default:
				return rule.source;
		}
	}

	const requests = [];
	for (let i = 0; i < count; i++) {
		let kind = random.weighted(REQUEST_MIX);
		// A small rule set may have no rule of a kind: ask for a page instead.
		if (kind !== 'miss' && byKind[kind].length === 0) {
			kind = 'miss';
		}
		if (kind === 'miss') {
			requests.push({ url: miss(), kind, ruleId: null });
			continue;
		}
		const rule = random.pick(byKind[kind]);
		const url =
			kind === 'exact' ? exactHit(rule) : kind === 'query' ? queryHit(rule) : regexExamples.get(rule.id)(random);
		requests.push({ url, kind, ruleId: rule.id });
	}
	return requests;
}

/** When the payloads say WordPress built them, fixed so a seed always gives the same bytes. */
const GENERATED_AT = '2027-01-01T00:00:00Z';

/** The rules endpoint's payload for these rules, as contract/payload.json describes it. */
export function rulesPayload(rules) {
	return {
		schema: 1,
		version: createHash('sha256').update(JSON.stringify(rules)).digest('hex'),
		generatedAt: GENERATED_AT,
		rules,
		skipped: { total: 0, byReason: { condition: 0, action: 0, code: 0, 'empty-target': 0 } },
	};
}

/**
 * The payload's JSON as WordPress's REST API sends it: `wp_json_encode()` with its default flags,
 * which escape every `/`. The data here is ASCII, so nothing else is escaped. In JSON a `/` can
 * only be inside a string, so escaping them all keeps the JSON the same.
 */
export function wireJson(payload) {
	return JSON.stringify(payload).replaceAll('/', '\\/');
}
