// A site under a base, with trailingSlash: 'always' and a sync path of its own, which needs a file
// extension for Astro to answer it without a trailing slash.
import node from '@astrojs/node';
import { defineConfig } from 'astro/config';
import redirectSync from '@wpdoctor/astro-redirect-sync';

export default defineConfig({
	output: 'server',
	base: '/shop',
	trailingSlash: 'always',
	adapter: node({ mode: 'standalone' }),
	integrations: [
		redirectSync({
			wordpressUrl: process.env.FIXTURE_WORDPRESS_URL ?? 'http://127.0.0.1:9',
			syncPath: '/hooks/redirect-sync.json',
		}),
	],
});
