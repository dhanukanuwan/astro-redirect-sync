import { describe, expect, test } from 'vitest';
import { compileRules, matchRule, type RedirectRule } from '../src/matcher/index.js';
import { astroKeeps, unreachableRules, type TrailingSlash } from '../src/runtime/trailing-slash.js';

const SETTINGS: TrailingSlash[] = ['always', 'never', 'ignore'];

function rule(id: number, source: string, options: Partial<RedirectRule> = {}): RedirectRule {
	const regex = options.regex ?? false;
	return {
		id,
		source,
		key: regex ? 'regex' : source.toLowerCase().replace(/\/$/, ''),
		target: '/target',
		status: 301,
		regex,
		ignoreCase: true,
		ignoreTrailing: false,
		query: 'ignore',
		...options,
	};
}

const regex = (id: number, source: string) => rule(id, source, { regex: true });
const loose = (id: number, source: string) => rule(id, source, { ignoreTrailing: true });

describe('astroKeeps', () => {
	// As redirectTrailingSlash() in Astro's core/routing/trailing-slash-handler.js decides.
	test.each([
		['/', true, true, true],
		['/old-page', false, true, true],
		['/old-page/', true, false, true],
		['/old-page//', false, false, false],
		['/file.txt', true, true, true],
		['/file.txt/', true, false, true],
		['/dir.v2/page', false, true, true],
		['/_astro/app.js', true, true, true],
		['/_internal', true, true, true],
		['/_internal/', true, true, true],
		['/@id/x', true, true, true],
		['/.well-known/x', true, true, true],
		['//', false, false, false],
		['/a/_b', false, true, true],
	])('%s: always %s, never %s, ignore %s', (path, always, never, ignore) => {
		expect(SETTINGS.map((setting) => astroKeeps(setting, path))).toEqual([always, never, ignore]);
	});
});

describe('unreachableRules', () => {
	test('a rule that ignores the trailing slash always has a form Astro keeps', () => {
		const rules = [loose(1, '/old-page'), loose(2, '/old-page/'), loose(3, '/')];
		for (const setting of SETTINGS) {
			expect(unreachableRules(rules, setting)).toEqual([]);
		}
	});

	test('a strict rule is unreachable where Astro redirects its path', () => {
		const rules = [
			rule(1, '/old-page'),
			rule(2, '/old-page/'),
			rule(3, '/file.txt'),
			rule(4, '/_internal'),
			rule(5, '/'),
			rule(6, '/search?q=1'),
			rule(7, 'https://www.example.com/moved'),
			rule(8, '/double//'),
			loose(9, '/double//'),
			rule(10, 'no-leading-slash'),
		];
		expect(unreachableRules(rules, 'always')).toEqual([1, 6, 7, 8, 9]);
		expect(unreachableRules(rules, 'never')).toEqual([2, 8, 9]);
		expect(unreachableRules(rules, 'ignore')).toEqual([8, 9]);
	});

	test('a regex rule is reported only when its pattern can match nothing Astro keeps', () => {
		const rules = [
			regex(1, '^/old-page$'),
			regex(2, '^/old-page/?$'),
			regex(3, '^/archive/(\\d+)$'),
			regex(4, '^/shop/(.*)$'),
			regex(5, '^/blog/([a-z0-9-]+)/$'),
			regex(6, '^/old\\.html$'),
			regex(7, '^/_x$'),
			regex(8, '^/(\\w+)$'),
			regex(9, '^/a|^/b$'),
			regex(10, '^/x(?=y)$'),
			regex(11, '^/$'),
			regex(12, '^/old-page'),
			regex(13, '/old-page$'),
			regex(14, '^/[a-z/]+$'),
			regex(15, '^/(?:docs|guide)$'),
			regex(16, '^/page-[0-9]{1,3}$'),
			regex(17, '^/tag/[^/?.]+/$'),
			regex(18, '^/feed/.*+$'),
			regex(19, '^/a\\$'),
			regex(20, '^/(?<name>[a-z]+)-old$'),
		];
		expect(unreachableRules(rules, 'always')).toEqual([1, 3, 16, 20]);
		expect(unreachableRules(rules, 'never')).toEqual([5, 17]);
		expect(unreachableRules(rules, 'ignore')).toEqual([]);
	});

	test('IDs are ascending, each once', () => {
		const rules = [rule(9, '/a'), rule(3, '/b'), rule(9, '/c')];
		expect(unreachableRules(rules, 'always')).toEqual([3, 9]);
	});
});

describe('against the matcher', () => {
	const rules = [
		rule(1, '/old-page'),
		rule(2, '/old-page/'),
		loose(3, '/loose'),
		loose(4, '/loose/'),
		rule(5, '/file.txt'),
		rule(6, '/double//'),
		regex(7, '^/old-page$'),
		regex(8, '^/archive/(\\d+)$'),
		regex(9, '^/blog/([a-z0-9-]+)/$'),
		regex(10, '^/page-[0-9]{1,3}$'),
		regex(11, '^/shop/(.*)$'),
		regex(12, '^/(?<name>[a-z]+)-old$'),
		rule(13, '/_internal'),
		rule(14, '/Mixed-Case'),
	];
	// Each rule's path, and the same with a slash more or less, an extension, a query and a case change.
	const requests = [
		...new Set(
			[
				'/old-page',
				'/loose',
				'/file.txt',
				'/double',
				'/archive/12',
				'/blog/post',
				'/page-7',
				'/shop/hat',
				'/shop',
				'/name-old',
				'/_internal',
				'/mixed-case',
			].flatMap((path) =>
				[path, `${path}/`, `${path}//`, `${path}.html`, `${path}?a=1`, `${path}/?a=1`].flatMap((request) => [
					request,
					request.toUpperCase(),
				]),
			),
		),
	];

	test.each(SETTINGS)(
		'%s: no rule reported matches a request Astro keeps, and every other plain rule does',
		(setting) => {
			const unreachable = new Set(unreachableRules(rules, setting));
			for (const tested of rules) {
				const index = compileRules([tested]);
				const kept = requests.filter(
					(request) => astroKeeps(setting, request.split('?')[0] ?? request) && matchRule(index, request) !== null,
				);
				if (unreachable.has(tested.id)) {
					expect({ rule: tested.id, kept }).toEqual({ rule: tested.id, kept: [] });
				} else if (!tested.regex) {
					expect({ rule: tested.id, matched: kept.length > 0 }).toEqual({ rule: tested.id, matched: true });
				}
			}
		},
	);
});
