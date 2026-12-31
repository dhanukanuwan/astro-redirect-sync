/**
 * The one thing this package takes from `cloudflare:workers`, which only workerd provides. Declared
 * here rather than through `@cloudflare/workers-types`, so its globals stay out of the package.
 */
declare module 'cloudflare:workers' {
	export const env: object;
}
