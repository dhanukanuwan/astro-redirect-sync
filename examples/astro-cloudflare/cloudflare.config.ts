import { bindings, defineConfig } from 'cf/config';

export default defineConfig({
	worker: {
		name: 'example-astro-cloudflare',
		compatibilityDate: '2026-12-01',
		env: {
			// The store for the rules: cloudflareKV({ binding: 'REDIRECTS' }) in astro.config.mjs.
			REDIRECTS: bindings.kv(),
			// The secret WordPress has. Locally it comes from .dev.vars; deployed, from the
			// Worker's secrets.
			WPDOCTOR_SECRET: bindings.secret(),
		},
	},
});
