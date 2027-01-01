/**
 * The Astro integration: checks the options, declares the secret, adds the sync route and the
 * middleware, and writes what the server bundle needs into a virtual module.
 */
import { createRequire } from 'node:module';
import { isAbsolute, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AstroConfig, AstroIntegration } from 'astro';
import { envField } from 'astro/config';
import { WORDPRESS_URL_VARIABLE, toExclusion, type RuntimeSettings } from '../runtime/settings.js';
import { SECRET_VARIABLE } from '../runtime/sync.js';
import type { StorageDescriptor } from '../storage/descriptor.js';
import { memory } from '../storage/descriptors.js';
import { resolveOptions, type RedirectSyncOptions, type ResolvedOptions } from './options.js';

const PACKAGE = '@wpdoctor/astro-redirect-sync';
const CORE = '@wpdoctor/astro-redirect-sync-core';

/** The module the runtime reads its settings and its store from. */
export const VIRTUAL_CONFIG = `virtual:${PACKAGE}/config`;
const RESOLVED_CONFIG = `\0${VIRTUAL_CONFIG}`;

/** A path whose last segment has a file extension, as Astro tells files from pages. */
const WITH_FILE_EXTENSION = /\/[^/]+\.\w+$/;

/**
 * The site's 404 page, as the component path Astro gives `astro:route:setup`, relative to the
 * root: `404.astro`, `404.md` or another page type, or `404/index.*`, in the pages folder.
 */
export function isNotFoundPage(component: string, pagesDir: string): boolean {
	if (!component.startsWith(pagesDir)) {
		return false;
	}
	return /^404(?:\/index)?\.\w+$/.test(component.slice(pagesDir.length));
}

/** The pages folder relative to the root, with forward slashes and a trailing one. */
export function pagesFolder(config: Pick<AstroConfig, 'root' | 'srcDir'>): string {
	const folder = relative(fileURLToPath(config.root), fileURLToPath(new URL('pages/', config.srcDir)));
	return `${folder.split('\\').join('/')}/`;
}

/** This module's own folder's files, which Astro imports by path. */
function own(file: string): string {
	return fileURLToPath(new URL(file, import.meta.url));
}

/**
 * Hosts that run a site in many instances at once, by their adapter's name, with the shared store
 * that suits each. Vercel's adapter was named `@astrojs/vercel/serverless` before version 8.
 */
const MANY_INSTANCE_HOSTS = [
	{
		adapter: '@astrojs/cloudflare',
		host: 'Cloudflare',
		instances: 'isolate',
		store: "cloudflareKV({ binding: 'REDIRECTS' })",
	},
	{ adapter: '@astrojs/netlify', host: 'Netlify', instances: 'function instance', store: 'netlifyBlobs()' },
	{ adapter: '@astrojs/vercel', host: 'Vercel', instances: 'function instance', store: 'upstash()' },
] as const;

/**
 * The warning for a site that keeps its rules in memory() on a host that runs many instances,
 * or undefined. WordPress's notify reaches one instance; the others would keep the rules they have
 * until they restart. pollInterval makes each instance check WordPress itself, as the README says.
 */
export function memoryStoreWarning(options: ResolvedOptions, adapterName: string | undefined): string | undefined {
	if (adapterName === undefined || options.pollInterval !== undefined) {
		return undefined;
	}
	if (options.storage.entrypoint !== memory().entrypoint) {
		return undefined;
	}
	const found = MANY_INSTANCE_HOSTS.find(
		({ adapter }) => adapterName === adapter || adapterName.startsWith(`${adapter}/`),
	);
	if (found === undefined) {
		return undefined;
	}
	return `storage is memory(), which keeps the rules in each server instance's memory. On ${found.host} every ${found.instances} has its own, and WordPress's notify reaches only one of them: the others keep the rules they have until they restart. Give the integration a shared store, such as storage: ${found.store}, or set pollInterval so that every instance checks WordPress itself.`;
}

/** The paths the middleware leaves alone: Astro's own, and the sync route's. */
function ownPaths(config: AstroConfig, syncPath: string): string[] {
	const base = config.base.replace(/\/+$/, '');
	return [
		`${base}/${config.build.assets}`,
		`${base}/_image`,
		`${base}/_actions`,
		`${base}/_server-islands`,
		`${base}${syncPath}`,
	];
}

/** What the runtime is given: the options it uses, with every path to leave alone. */
export function runtimeSettings(options: ResolvedOptions, config: AstroConfig): RuntimeSettings {
	return {
		wordpressUrl: options.wordpressUrl,
		restUrl: options.restUrl,
		exclude: [...ownPaths(config, options.syncPath), ...options.exclude].map(toExclusion),
		forwardQueryOnMiss: options.forwardQueryOnMiss,
		redirectBy: options.redirectBy,
		checkInterval: options.checkInterval,
		pollInterval: options.pollInterval,
		trailingSlash: config.trailingSlash,
	};
}

/** The part of Vite's plugin context the virtual module needs. */
interface ResolveContext {
	resolve(source: string, importer?: string, options?: { skipSelf?: boolean }): Promise<{ id: string } | null>;
}

/**
 * The file a storage descriptor names. A file of the site's own is relative to the project's root.
 * A package is looked for as Astro looks for session drivers: from this package's folder, or
 * Astro's for an unstorage driver (`unstorage/drivers/*` is Astro's dependency), so pnpm's strict
 * `node_modules` finds it; then from the project's root.
 */
export async function storageModule(
	context: ResolveContext,
	descriptor: StorageDescriptor,
	root: URL,
): Promise<string> {
	const { entrypoint } = descriptor;
	const specifier = entrypoint instanceof URL ? fileURLToPath(entrypoint) : entrypoint;
	if (isAbsolute(specifier)) {
		return specifier;
	}
	if (/^\.\.?\//.test(specifier)) {
		return fileURLToPath(new URL(specifier, root));
	}
	if (specifier.startsWith(`${PACKAGE}/`)) {
		// This package's own modules, found through its exports wherever it is installed.
		return fileURLToPath(import.meta.resolve(specifier));
	}
	const fromRoot = fileURLToPath(new URL('package.json', root));
	const importers =
		descriptor.type === 'unstorage'
			? [createRequire(import.meta.url).resolve('astro/package.json'), fromRoot]
			: [own('./index.js'), fromRoot];
	for (const importer of importers) {
		const found = await context.resolve(specifier, importer, { skipSelf: true });
		if (found !== null) {
			return found.id;
		}
	}
	throw new Error(
		`redirectSync(): the storage module ${specifier} can't be found. Install the package that provides it in your project.`,
	);
}

/** The virtual module's code. */
export function virtualModule(settings: RuntimeSettings, descriptor: StorageDescriptor, file: string): string {
	const written = { ...descriptor, entrypoint: String(descriptor.entrypoint) };
	return [
		`import factory from ${JSON.stringify(file)};`,
		`export const settings = ${JSON.stringify(settings)};`,
		`export const storage = { descriptor: ${JSON.stringify(written)}, factory };`,
		'',
	].join('\n');
}

/**
 * Applies the WordPress Redirection plugin's rules in an Astro site with server output, kept in
 * sync by the WPDoctor Redirection Sync for Astro plugin's notify.
 *
 * @throws {TypeError} When an option is invalid, naming each and what it takes.
 */
export default function redirectSync(options: RedirectSyncOptions = {}): AstroIntegration {
	const resolved = resolveOptions(options);
	let settings: RuntimeSettings | undefined;
	let root: URL | undefined;
	/** The pages folder, once the route and middleware are added: only then is a 404 page changed. */
	let pagesDir: string | undefined;
	/** The 404 pages already reported: Astro sets routes up more than once in a build. */
	const reported = new Set<string>();

	const plugin = {
		name: PACKAGE,
		resolveId(id: string) {
			return id === VIRTUAL_CONFIG ? RESOLVED_CONFIG : undefined;
		},
		async load(this: ResolveContext, id: string) {
			if (id !== RESOLVED_CONFIG) {
				return undefined;
			}
			if (settings === undefined || root === undefined) {
				throw new Error(`${VIRTUAL_CONFIG} was loaded before Astro's config was done.`);
			}
			return virtualModule(settings, resolved.storage, await storageModule(this, resolved.storage, root));
		},
	};

	return {
		name: PACKAGE,
		hooks: {
			'astro:config:setup'({ config, updateConfig, addMiddleware, injectRoute }) {
				updateConfig({
					env: {
						schema: {
							// Optional, so a site without it still builds; its sync route then answers 503.
							[SECRET_VARIABLE]: envField.string({ context: 'server', access: 'secret', optional: true }),
							// Without the option, the address comes from the environment at runtime:
							// `secret` is what makes Astro read a variable then, not at build time.
							// Without either, the sync route answers 502 and nothing is redirected.
							...(resolved.wordpressUrl === undefined
								? {
										[WORDPRESS_URL_VARIABLE]: envField.string({
											context: 'server',
											access: 'secret',
											optional: true,
										}),
									}
								: {}),
						},
					},
					// The runtime imports astro:* modules, which only work bundled.
					vite: { ssr: { noExternal: [PACKAGE, CORE] }, plugins: [plugin] },
				});
				if (config.adapter === undefined) {
					// Nothing can answer at runtime; astro:config:done says so. The runtime module
					// still works in prerendered pages, with the rules read at build time.
					return;
				}
				if (config.trailingSlash === 'always' && !WITH_FILE_EXTENSION.test(resolved.syncPath)) {
					throw new TypeError(
						`redirectSync(): with trailingSlash: 'always', Astro answers ${resolved.syncPath} only at ${resolved.syncPath}/, and WordPress sends its notify to ${resolved.syncPath} without following redirects. Give syncPath a file extension, here and in the WordPress plugin's Sync path setting, such as ${resolved.syncPath}.json, or set trailingSlash to 'ignore' or 'never'.`,
					);
				}
				injectRoute({ pattern: resolved.syncPath, entrypoint: own('./sync-route.js'), prerender: false });
				if (resolved.middleware === 'pre') {
					addMiddleware({ order: 'pre', entrypoint: own('./middleware.js') });
				}
				pagesDir = pagesFolder(config);
			},
			'astro:route:setup'({ route, logger }) {
				// A request that no page answers gets the 404 page. A prerendered one is served as a
				// file, without the middleware, so the paths WordPress redirects most, pages that are
				// gone, would never be redirected. Whether or not middleware: false.
				if (pagesDir === undefined || route.prerender === false || !isNotFoundPage(route.component, pagesDir)) {
					return;
				}
				route.prerender = false;
				if (reported.has(route.component)) {
					return;
				}
				reported.add(route.component);
				logger.info(
					`${route.component} is rendered on demand, so that redirects also reach paths no page answers: a prerendered 404 page is served without middleware.`,
				);
			},
			'astro:config:done'({ config, buildOutput, logger }) {
				root = config.root;
				settings = runtimeSettings(resolved, config);
				if (buildOutput === 'static') {
					logger.warn(
						'Redirects need on-demand rendering: add an adapter, such as @astrojs/node. Without one there is no sync route and no middleware; isRedirected() and the rest of @wpdoctor/astro-redirect-sync/runtime still work in prerendered pages, with the rules read from WordPress at build time.',
					);
					return;
				}
				const memoryWarning = memoryStoreWarning(resolved, config.adapter?.name);
				if (memoryWarning !== undefined) {
					logger.warn(memoryWarning);
				}
			},
		},
	};
}

export type { RedirectSyncOptions } from './options.js';
