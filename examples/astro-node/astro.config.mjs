// @ts-check
import node from '@astrojs/node';
import redirectSync, { memory } from '@wpdoctor/astro-redirect-sync';
import { defineConfig } from 'astro/config';

export default defineConfig({
	// Redirects are answered on demand, so the site needs an adapter. Pages can still be prerendered.
	adapter: node({ mode: 'standalone' }),
	integrations: [
		redirectSync({
			// The e2e suite's WordPress (.wp-env.e2e.json in the repository's root). Put your own here.
			wordpressUrl: 'http://localhost:8892',
			// One Node process: the rules in its memory are enough. With several processes or
			// machines, use a shared store (redis(), upstash()) so a notify reaches all of them.
			storage: memory(),
			// The site's own API: no rule redirects anything under /api.
			exclude: ['/api'],
		}),
	],
});
