// The packed integration in a site with server output. The site places the middleware itself
// (middleware: false), and its store is a module of its own that starts with one rule, so the
// smoke test needs no WordPress.
import node from '@astrojs/node';
import { defineConfig } from 'astro/config';
import redirectSync from '@wpdoctor/astro-redirect-sync';

export default defineConfig({
	output: 'server',
	adapter: node({ mode: 'standalone' }),
	integrations: [
		redirectSync({
			wordpressUrl: 'https://cms.example.com',
			storage: { entrypoint: './src/redirect-storage.mjs' },
			middleware: false,
		}),
	],
});
