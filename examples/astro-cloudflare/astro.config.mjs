// @ts-check
import cloudflare from '@astrojs/cloudflare';
import redirectSync, { cloudflareKV } from '@wpdoctor/astro-redirect-sync';
import { defineConfig } from 'astro/config';

export default defineConfig({
	// Redirects are answered on demand, so the site needs an adapter. Pages can still be prerendered.
	adapter: cloudflare(),
	integrations: [
		redirectSync({
			// The e2e suite's WordPress (.wp-env.e2e.json in the repository's root). Put your own here.
			wordpressUrl: 'http://localhost:8892',
			// Workers KV, which every isolate in every location reads: the binding is declared in
			// cloudflare.config.ts.
			storage: cloudflareKV({ binding: 'REDIRECTS' }),
			// The site's own API: no rule redirects anything under /api.
			exclude: ['/api'],
		}),
	],
});
