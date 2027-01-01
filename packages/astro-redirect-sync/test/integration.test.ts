import { fileURLToPath, pathToFileURL } from 'node:url';
import type { AstroConfig, AstroIntegrationLogger, HookParameters } from 'astro';
import { describe, expect, test, vi } from 'vitest';
import notify from '../../../contract/notify.json' with { type: 'json' };
import redirectSync, {
	VIRTUAL_CONFIG,
	runtimeSettings,
	storageModule,
	virtualModule,
} from '../src/integration/index.js';
import { isSyncPath, resolveOptions } from '../src/integration/options.js';
import { exclusionTest } from '../src/runtime/settings.js';
import { cloudflareKV, memory, unstorage } from '../src/storage/descriptors.js';

const URL_OPTIONS = { wordpressUrl: 'https://cms.example.com' };

describe('options', () => {
	test('defaults', () => {
		expect(resolveOptions(URL_OPTIONS)).toEqual({
			wordpressUrl: 'https://cms.example.com',
			restUrl: undefined,
			storage: memory(),
			syncPath: '/_wpdoctor/redirect-sync',
			exclude: [],
			forwardQueryOnMiss: false,
			redirectBy: 'redirection',
			checkInterval: 30,
			pollInterval: undefined,
			middleware: 'pre',
		});
	});

	test.each([
		['no options at all, as astro add writes it', undefined],
		['no wordpressUrl', {}],
	])('%s: the address comes from WPDOCTOR_WORDPRESS_URL at runtime', (_name, options) => {
		expect(resolveOptions(options)).toEqual({ ...resolveOptions(URL_OPTIONS), wordpressUrl: undefined });
		expect(() => redirectSync()).not.toThrow();
	});

	test('every option, given', () => {
		const options = {
			wordpressUrl: 'http://localhost:8888/cms',
			restUrl: 'http://localhost:8888/cms/?rest_route=/',
			storage: cloudflareKV({ binding: 'REDIRECTS' }),
			syncPath: '/hooks/sync',
			exclude: ['/api', /^\/preview\//],
			forwardQueryOnMiss: true,
			redirectBy: false as const,
			checkInterval: 0.5,
			pollInterval: 300,
			middleware: false as const,
		};
		expect(resolveOptions(options)).toEqual(options);
	});

	test.each(notify.syncPath.valid.map((example) => [example.why, example.path]))(
		'the contract’s valid sync path (%s) is accepted',
		(_why, path) => {
			expect(isSyncPath(path)).toBe(true);
			expect(resolveOptions({ ...URL_OPTIONS, syncPath: path }).syncPath).toBe(path);
		},
	);

	test.each(notify.syncPath.invalid.map((example) => [example.why, example.path]))(
		'the contract’s invalid sync path (%s) is refused',
		(_why, path) => {
			expect(isSyncPath(path)).toBe(false);
			expect(() => resolveOptions({ ...URL_OPTIONS, syncPath: path })).toThrow(
				/syncPath: syncPath is "\/" and one or more/,
			);
		},
	);

	test.each([
		[
			'a wordpressUrl that isn’t a URL',
			{ wordpressUrl: 'cms.example.com' },
			'wordpressUrl: wordpressUrl is the address',
		],
		[
			'a wordpressUrl that isn’t http',
			{ wordpressUrl: 'ftp://cms.example.com' },
			'wordpressUrl: wordpressUrl is the address',
		],
		[
			'a wordpressUrl with a password, which would be written into the bundle',
			{ wordpressUrl: 'https://admin:secret@cms.example.com' },
			'without a user name or password',
		],
		['a restUrl that isn’t a URL', { ...URL_OPTIONS, restUrl: '/?rest_route=/' }, 'restUrl: restUrl is the address'],
		['storage that isn’t a descriptor', { ...URL_OPTIONS, storage: 'memory' }, 'storage: storage takes memory()'],
		['storage without an entrypoint', { ...URL_OPTIONS, storage: { entrypoint: '' } }, 'storage: storage takes'],
		[
			'storage config with a function',
			{ ...URL_OPTIONS, storage: { entrypoint: './s.ts', config: { make: () => undefined } } },
			'with config that JSON can hold',
		],
		[
			'storage config with a date',
			{ ...URL_OPTIONS, storage: { entrypoint: './s.ts', config: { at: new Date() } } },
			'with config that JSON can hold',
		],
		[
			'storage config with a number JSON can’t hold',
			{ ...URL_OPTIONS, storage: { entrypoint: './s.ts', config: { n: [Number.NaN] } } },
			'with config that JSON can hold',
		],
		[
			'storage of another type',
			{ ...URL_OPTIONS, storage: { entrypoint: './s.ts', type: 'kv' } },
			'storage: storage takes',
		],
		['a syncPath that isn’t a string', { ...URL_OPTIONS, syncPath: 1 }, 'syncPath: syncPath is a path'],
		['exclude that isn’t a list', { ...URL_OPTIONS, exclude: '/api' }, 'exclude'],
		[
			'an exclude path without its /',
			{ ...URL_OPTIONS, exclude: ['api'] },
			'exclude.0: exclude takes paths that start with "/"',
		],
		[
			'forwardQueryOnMiss that isn’t a boolean',
			{ ...URL_OPTIONS, forwardQueryOnMiss: 'yes' },
			'forwardQueryOnMiss is true or false',
		],
		['an empty redirectBy', { ...URL_OPTIONS, redirectBy: '' }, 'redirectBy is the X-Redirect-By header’s value'],
		['a checkInterval of 0', { ...URL_OPTIONS, checkInterval: 0 }, 'checkInterval'],
		[
			'a checkInterval that isn’t a number',
			{ ...URL_OPTIONS, checkInterval: '30' },
			'checkInterval is a number of seconds',
		],
		['an endless pollInterval', { ...URL_OPTIONS, pollInterval: Number.POSITIVE_INFINITY }, 'pollInterval'],
		['middleware post', { ...URL_OPTIONS, middleware: 'post' }, "middleware is 'pre' or false"],
		['an option that doesn’t exist', { ...URL_OPTIONS, header: 'x' }, 'header'],
	])('%s: refused', (_name, options, message) => {
		expect(() => resolveOptions(options)).toThrow(TypeError);
		expect(() => resolveOptions(options)).toThrow(message);
	});

	test('every problem is named at once', () => {
		expect(() => resolveOptions({ wordpressUrl: 'x', syncPath: '/x/', checkInterval: -1 })).toThrow(
			/^redirectSync\(\) options: wordpressUrl: .*; syncPath: .*; checkInterval: .*\.$/,
		);
	});

	test('transformLocation: refused, saying where it goes instead', () => {
		expect(() => resolveOptions({ ...URL_OPTIONS, transformLocation: (location: string) => location })).toThrow(
			'Set middleware: false, and pass transformLocation to redirectMiddleware() from @wpdoctor/astro-redirect-sync/runtime',
		);
	});

	test('a storage entrypoint may be a URL, and unstorage descriptors pass', () => {
		const url = new URL('file:///site/src/storage.ts');
		expect(resolveOptions({ ...URL_OPTIONS, storage: { entrypoint: url } }).storage).toEqual({ entrypoint: url });
		const driver = unstorage({ entrypoint: 'unstorage/drivers/fs-lite', config: { base: './.cache' } });
		expect(resolveOptions({ ...URL_OPTIONS, storage: driver }).storage).toEqual(driver);
	});
});

function config(overrides: Partial<AstroConfig> = {}): AstroConfig {
	return {
		root: new URL('file:///site/'),
		srcDir: new URL('file:///site/src/'),
		base: '/',
		trailingSlash: 'ignore',
		build: { assets: '_astro' },
		adapter: { name: '@astrojs/node', hooks: {} },
		...overrides,
	} as unknown as AstroConfig;
}

interface Plugin {
	name: string;
	resolveId(id: string): string | undefined;
	load(this: unknown, id: string): Promise<string | undefined>;
}

/** Runs the integration's hooks with stand-ins for Astro's, and records what they did. */
function run(
	options: Parameters<typeof redirectSync>[0],
	astroConfig = config(),
	buildOutput: 'static' | 'server' = 'server',
) {
	const integration = redirectSync(options);
	const updates: Record<string, unknown>[] = [];
	const routes: unknown[] = [];
	const middleware: unknown[] = [];
	const warnings: string[] = [];
	const infos: string[] = [];
	const setup = integration.hooks['astro:config:setup'];
	const done = integration.hooks['astro:config:done'];
	const routeSetup = integration.hooks['astro:route:setup'];
	const logger = {
		warn: (text: string) => warnings.push(text),
		info: (text: string) => infos.push(text),
	} as unknown as AstroIntegrationLogger;
	const hooks = {
		setup: () =>
			setup?.({
				config: astroConfig,
				updateConfig: (update: Record<string, unknown>) => updates.push(update),
				injectRoute: (route: unknown) => routes.push(route),
				addMiddleware: (entry: unknown) => middleware.push(entry),
				logger,
			} as unknown as HookParameters<'astro:config:setup'>),
		done: () => done?.({ config: astroConfig, buildOutput, logger } as unknown as HookParameters<'astro:config:done'>),
		/** Runs astro:route:setup on a route, and gives its prerender option afterwards. */
		route: async (component: string, prerender?: boolean) => {
			const route: { component: string; prerender?: boolean } = { component };
			if (prerender !== undefined) {
				route.prerender = prerender;
			}
			await routeSetup?.({ route, logger });
			return route.prerender;
		},
	};
	const plugin = () => {
		const vite = updates[0]?.vite as { plugins: Plugin[] } | undefined;
		const found = vite?.plugins[0];
		if (found === undefined) {
			throw new Error('the integration added no Vite plugin');
		}
		return found;
	};
	return { integration, hooks, updates, routes, middleware, warnings, infos, plugin };
}

describe('astro:config:setup', () => {
	test('declares WPDOCTOR_SECRET as an optional server secret, and bundles both packages', async () => {
		const { hooks, updates } = run(URL_OPTIONS);
		await hooks.setup();
		expect(updates).toHaveLength(1);
		const [update] = updates as [{ env: { schema: Record<string, unknown> }; vite: { ssr: unknown } }];
		expect(update.env.schema.WPDOCTOR_SECRET).toEqual({
			type: 'string',
			context: 'server',
			access: 'secret',
			optional: true,
		});
		expect(update.vite.ssr).toEqual({
			noExternal: ['@wpdoctor/astro-redirect-sync', '@wpdoctor/astro-redirect-sync-core'],
		});
		expect(update.env.schema).not.toHaveProperty('WPDOCTOR_WORDPRESS_URL');
	});

	test('without wordpressUrl: declares WPDOCTOR_WORDPRESS_URL as an optional server secret, read at runtime', async () => {
		const { hooks, updates } = run({});
		await hooks.setup();
		const [update] = updates as [{ env: { schema: Record<string, unknown> } }];
		expect(Object.keys(update.env.schema)).toEqual(['WPDOCTOR_SECRET', 'WPDOCTOR_WORDPRESS_URL']);
		expect(update.env.schema.WPDOCTOR_WORDPRESS_URL).toEqual({
			type: 'string',
			context: 'server',
			access: 'secret',
			optional: true,
		});
	});

	test('injects the sync route at syncPath, on demand, and the middleware before the site’s', async () => {
		const { hooks, routes, middleware } = run({ ...URL_OPTIONS, syncPath: '/hooks/sync' });
		await hooks.setup();
		const [route] = routes as [{ pattern: string; entrypoint: string; prerender: boolean }];
		expect(routes).toHaveLength(1);
		expect(route.pattern).toBe('/hooks/sync');
		expect(route.prerender).toBe(false);
		expect(route.entrypoint).toMatch(/integration[/\\]sync-route\.js$/);
		const [entry] = middleware as [{ order: string; entrypoint: string }];
		expect(middleware).toHaveLength(1);
		expect(entry.order).toBe('pre');
		expect(entry.entrypoint).toMatch(/integration[/\\]middleware\.js$/);
	});

	test('middleware: false: the route, but no middleware', async () => {
		const { hooks, routes, middleware } = run({ ...URL_OPTIONS, middleware: false });
		await hooks.setup();
		expect(routes).toHaveLength(1);
		expect(middleware).toEqual([]);
	});

	test('no adapter: neither route nor middleware, but the virtual module still comes', async () => {
		const { hooks, routes, middleware, updates } = run(URL_OPTIONS, config({ adapter: undefined }));
		await hooks.setup();
		expect(routes).toEqual([]);
		expect(middleware).toEqual([]);
		expect(updates).toHaveLength(1);
	});

	test.each([
		['the default path', '/_wpdoctor/redirect-sync', true],
		['a path of its own', '/hooks/sync', true],
		['a path with a file extension', '/hooks/sync.json', false],
	])(
		'trailingSlash: always, with %s: refused unless Astro can answer it without the slash',
		async (_name, syncPath, refused) => {
			const { hooks, routes } = run({ ...URL_OPTIONS, syncPath }, config({ trailingSlash: 'always' }));
			if (refused) {
				expect(hooks.setup).toThrow(`with trailingSlash: 'always', Astro answers ${syncPath} only at ${syncPath}/`);
			} else {
				await hooks.setup();
				expect(routes).toHaveLength(1);
			}
		},
	);

	test('trailingSlash: always without an adapter: nothing is injected, so nothing is refused', async () => {
		const { hooks } = run(URL_OPTIONS, config({ trailingSlash: 'always', adapter: undefined }));
		await expect(Promise.resolve(hooks.setup())).resolves.toBeUndefined();
	});

	test('the options are checked when the integration is made', () => {
		expect(() => redirectSync({ wordpressUrl: 'nope' })).toThrow(TypeError);
	});
});

describe('astro:route:setup', () => {
	test.each([
		['src/pages/404.astro', undefined],
		['src/pages/404.astro', true],
		['src/pages/404.md', undefined],
		['src/pages/404.mdx', true],
		['src/pages/404/index.astro', undefined],
	])('%s (prerender %s) is made on demand, and says so', async (component, prerender) => {
		const { hooks, infos } = run(URL_OPTIONS);
		await hooks.setup();
		expect(await hooks.route(component, prerender)).toBe(false);
		expect(infos).toEqual([
			`${component} is rendered on demand, so that redirects also reach paths no page answers: a prerendered 404 page is served without middleware.`,
		]);
	});

	test.each([
		'src/pages/index.astro',
		'src/pages/404-old.astro',
		'src/pages/blog/404.astro',
		'src/404.astro',
		'src/pages/500.astro',
	])('%s is left alone', async (component) => {
		const { hooks, infos } = run(URL_OPTIONS);
		await hooks.setup();
		expect(await hooks.route(component)).toBeUndefined();
		expect(await hooks.route(component, true)).toBe(true);
		expect(infos).toEqual([]);
	});

	test('said once, though Astro sets the route up again', async () => {
		const { hooks, infos } = run(URL_OPTIONS);
		await hooks.setup();
		expect(await hooks.route('src/pages/404.astro')).toBe(false);
		expect(await hooks.route('src/pages/404.astro')).toBe(false);
		expect(infos).toHaveLength(1);
	});

	test('a 404 page already on demand: nothing to say', async () => {
		const { hooks, infos } = run(URL_OPTIONS);
		await hooks.setup();
		expect(await hooks.route('src/pages/404.astro', false)).toBe(false);
		expect(infos).toEqual([]);
	});

	test('middleware: false: the site’s own redirectMiddleware() needs it as much', async () => {
		const { hooks } = run({ ...URL_OPTIONS, middleware: false });
		await hooks.setup();
		expect(await hooks.route('src/pages/404.astro')).toBe(false);
	});

	test('the pages folder of a site with its own srcDir', async () => {
		const { hooks } = run(URL_OPTIONS, config({ srcDir: new URL('file:///site/app/') }));
		await hooks.setup();
		expect(await hooks.route('src/pages/404.astro')).toBeUndefined();
		expect(await hooks.route('app/pages/404.astro')).toBe(false);
	});

	test('no adapter: left prerendered, since nothing could render it on demand', async () => {
		const { hooks, infos } = run(URL_OPTIONS, config({ adapter: undefined }));
		await hooks.setup();
		expect(await hooks.route('src/pages/404.astro')).toBeUndefined();
		expect(infos).toEqual([]);
	});

	test('before astro:config:setup: left alone', async () => {
		const { hooks } = run(URL_OPTIONS);
		expect(await hooks.route('src/pages/404.astro')).toBeUndefined();
	});
});

describe('astro:config:done', () => {
	test('static output: a warning that redirects need on-demand rendering', async () => {
		const { hooks, warnings } = run(URL_OPTIONS, config({ adapter: undefined }), 'static');
		await hooks.setup();
		await hooks.done();
		expect(warnings).toEqual([expect.stringContaining('Redirects need on-demand rendering: add an adapter')]);
	});

	test('server output: no warning', async () => {
		const { hooks, warnings } = run(URL_OPTIONS);
		await hooks.setup();
		await hooks.done();
		expect(warnings).toEqual([]);
	});

	describe('memory() on a host that runs many instances', () => {
		const adapter = (name: string) => config({ adapter: { name, hooks: {} } });

		test.each([
			[
				'@astrojs/cloudflare',
				'On Cloudflare every isolate has its own',
				"storage: cloudflareKV({ binding: 'REDIRECTS' })",
			],
			['@astrojs/netlify', 'On Netlify every function instance has its own', 'storage: netlifyBlobs()'],
			['@astrojs/vercel', 'On Vercel every function instance has its own', 'storage: upstash()'],
			['@astrojs/vercel/serverless', 'On Vercel every function instance has its own', 'storage: upstash()'],
		])('%s: a warning that names a shared store', async (name, host, store) => {
			const { hooks, warnings } = run(URL_OPTIONS, adapter(name));
			await hooks.setup();
			await hooks.done();
			expect(warnings).toHaveLength(1);
			expect(warnings[0]).toContain("storage is memory(), which keeps the rules in each server instance's memory.");
			expect(warnings[0]).toContain(host);
			expect(warnings[0]).toContain(store);
			expect(warnings[0]).toContain('or set pollInterval');
		});

		test('as astro add writes it, with no options at all', async () => {
			const { hooks, warnings } = run(undefined, adapter('@astrojs/cloudflare'));
			await hooks.setup();
			await hooks.done();
			expect(warnings).toEqual([expect.stringContaining('storage is memory()')]);
		});

		test('memory() given explicitly warns the same', async () => {
			const { hooks, warnings } = run({ ...URL_OPTIONS, storage: memory() }, adapter('@astrojs/cloudflare'));
			await hooks.setup();
			await hooks.done();
			expect(warnings).toEqual([expect.stringContaining('storage is memory()')]);
		});

		test('a shared store: no warning', async () => {
			const { hooks, warnings } = run(
				{ ...URL_OPTIONS, storage: cloudflareKV({ binding: 'REDIRECTS' }) },
				adapter('@astrojs/cloudflare'),
			);
			await hooks.setup();
			await hooks.done();
			expect(warnings).toEqual([]);
		});

		test('pollInterval: no warning, since every instance checks WordPress itself', async () => {
			const { hooks, warnings } = run({ ...URL_OPTIONS, pollInterval: 60 }, adapter('@astrojs/netlify'));
			await hooks.setup();
			await hooks.done();
			expect(warnings).toEqual([]);
		});

		test.each(['@astrojs/node', '@astrojs/cloudflare-pages-lookalike', 'my-adapter'])(
			'%s: no warning',
			async (name) => {
				const { hooks, warnings } = run(URL_OPTIONS, adapter(name));
				await hooks.setup();
				await hooks.done();
				expect(warnings).toEqual([]);
			},
		);
	});
});

describe('the settings the runtime gets', () => {
	test('Astro’s own paths and the sync route are left alone, under the base, and the site’s exclude too', () => {
		const settings = runtimeSettings(
			resolveOptions({ ...URL_OPTIONS, exclude: ['/api', /^\/preview\//g], pollInterval: 60 }),
			config({ base: '/shop/', build: { assets: 'static' } as AstroConfig['build'], trailingSlash: 'never' }),
		);
		expect(settings).toEqual({
			wordpressUrl: 'https://cms.example.com',
			restUrl: undefined,
			exclude: [
				{ path: '/shop/static' },
				{ path: '/shop/_image' },
				{ path: '/shop/_actions' },
				{ path: '/shop/_server-islands' },
				{ path: '/shop/_wpdoctor/redirect-sync' },
				{ path: '/api' },
				{ pattern: '^\\/preview\\/', flags: '' },
			],
			forwardQueryOnMiss: false,
			redirectBy: 'redirection',
			checkInterval: 30,
			pollInterval: 60,
			trailingSlash: 'never',
		});
		const excluded = exclusionTest(settings.exclude);
		expect(excluded('/shop/_image')).toBe(true);
		expect(excluded('/shop/static/app.js')).toBe(true);
		expect(excluded('/shop/page')).toBe(false);
	});

	test('at the root, with no base', () => {
		const settings = runtimeSettings(resolveOptions(URL_OPTIONS), config());
		expect(settings.exclude.slice(0, 5)).toEqual([
			{ path: '/_astro' },
			{ path: '/_image' },
			{ path: '/_actions' },
			{ path: '/_server-islands' },
			{ path: '/_wpdoctor/redirect-sync' },
		]);
	});

	test('without wordpressUrl: none in the bundle, so the runtime reads WPDOCTOR_WORDPRESS_URL', () => {
		const settings = runtimeSettings(resolveOptions({}), config());
		expect(settings.wordpressUrl).toBeUndefined();
		expect(JSON.stringify(settings)).not.toContain('wordpressUrl');
	});
});

describe('the virtual module', () => {
	test('is resolved by its name only', async () => {
		const { hooks, plugin } = run(URL_OPTIONS);
		await hooks.setup();
		expect(plugin().resolveId(VIRTUAL_CONFIG)).toBe(`\0${VIRTUAL_CONFIG}`);
		expect(plugin().resolveId('astro:env/server')).toBeUndefined();
		expect(await plugin().load.call({}, '/site/src/page.astro')).toBeUndefined();
	});

	test('can’t be loaded before Astro’s config is done', async () => {
		const { hooks, plugin } = run(URL_OPTIONS);
		await hooks.setup();
		await expect(plugin().load.call({}, `\0${VIRTUAL_CONFIG}`)).rejects.toThrow('was loaded before Astro');
	});

	test('imports the storage module, and exports the settings and the descriptor', async () => {
		const { hooks, plugin } = run({ ...URL_OPTIONS, storage: { entrypoint: './src/storage.ts', config: { a: 1 } } });
		await hooks.setup();
		await hooks.done();
		const code = await plugin().load.call({}, `\0${VIRTUAL_CONFIG}`);
		expect(code).toContain(`import factory from ${JSON.stringify(fileURLToPath('file:///site/src/storage.ts'))};`);
		expect(code).toContain('export const settings = {"wordpressUrl":"https://cms.example.com",');
		expect(code).toContain(
			'export const storage = { descriptor: {"entrypoint":"./src/storage.ts","config":{"a":1}}, factory };',
		);
	});

	test('writes a URL entrypoint as text', () => {
		const code = virtualModule(
			runtimeSettings(resolveOptions(URL_OPTIONS), config()),
			{ entrypoint: new URL('file:///s.ts') },
			'/s.ts',
		);
		expect(code).toContain('descriptor: {"entrypoint":"file:///s.ts"}');
	});
});

describe('the storage module', () => {
	const root = new URL('file:///site/');
	const nowhere = { resolve: () => Promise.resolve(null) };

	test('a path, or a file URL, is used as it is', async () => {
		const path = fileURLToPath('file:///site/src/storage.ts');
		expect(await storageModule(nowhere, { entrypoint: path }, root)).toBe(path);
		expect(await storageModule(nowhere, { entrypoint: pathToFileURL(path) }, root)).toBe(path);
	});

	test('a relative path is the site’s own, from the project’s root', async () => {
		expect(await storageModule(nowhere, { entrypoint: './src/storage.ts' }, root)).toBe(
			fileURLToPath('file:///site/src/storage.ts'),
		);
		expect(await storageModule(nowhere, { entrypoint: '../shared/storage.ts' }, root)).toBe(
			fileURLToPath('file:///shared/storage.ts'),
		);
	});

	test('this package’s own modules come through its exports', async () => {
		const file = await storageModule(nowhere, memory(), root);
		expect(file).toMatch(/astro-redirect-sync[/\\]dist[/\\]storage[/\\]entrypoints[/\\]memory\.js$/);
	});

	test('a package: from this package’s folder first, then the project’s root', async () => {
		const importers: (string | undefined)[] = [];
		const context = {
			resolve: (_source: string, importer?: string) => {
				importers.push(importer);
				return Promise.resolve(importers.length === 2 ? { id: '/site/node_modules/my-store/index.js' } : null);
			},
		};
		expect(await storageModule(context, { entrypoint: 'my-store' }, root)).toBe('/site/node_modules/my-store/index.js');
		expect(importers[0]).toMatch(/integration[/\\]index\.js$/);
		expect(importers[1]).toBe(fileURLToPath('file:///site/package.json'));
	});

	test('an unstorage driver: from Astro’s folder first, as Astro finds its session drivers', async () => {
		const resolve = vi.fn(() => Promise.resolve({ id: '/astro/node_modules/unstorage/drivers/fs-lite.mjs' }));
		const descriptor = unstorage({ entrypoint: 'unstorage/drivers/fs-lite', config: {} });
		expect(await storageModule({ resolve }, descriptor, root)).toBe(
			'/astro/node_modules/unstorage/drivers/fs-lite.mjs',
		);
		expect(resolve).toHaveBeenCalledWith(
			'unstorage/drivers/fs-lite',
			expect.stringMatching(/astro[/\\]package\.json$/),
			{
				skipSelf: true,
			},
		);
	});

	test('a package found nowhere: a message that says to install it', async () => {
		await expect(storageModule(nowhere, { entrypoint: 'missing-store' }, root)).rejects.toThrow(
			"redirectSync(): the storage module missing-store can't be found. Install the package that provides it in your project.",
		);
	});
});
