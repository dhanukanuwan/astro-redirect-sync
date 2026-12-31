// Modules only an Astro build has. The integration's Vite plugin writes the first; Astro gives the
// second. Their values are checked where they are used, so they are typed loosely here.
declare module 'virtual:@wpdoctor/astro-redirect-sync/config' {
	/** The integration's options, as `RuntimeSettings`. */
	export const settings: unknown;
	/** The `storage` option's descriptor, and its module's default export. */
	export const storage: { descriptor: unknown; factory: unknown };
}

declare module 'astro:env/server' {
	export const getSecret: (key: string) => string | undefined;
}
