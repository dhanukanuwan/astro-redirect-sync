// The integration in a site with server output, as most sites use it. The tests set the WordPress
// address to a fake WordPress of their own.
import node from '@astrojs/node';
import { defineConfig } from 'astro/config';
import redirectSync from '@wpdoctor/astro-redirect-sync';

export default defineConfig({
	output: 'server',
	adapter: node({ mode: 'standalone' }),
	integrations: [
		redirectSync({
			wordpressUrl: process.env.FIXTURE_WORDPRESS_URL ?? 'http://127.0.0.1:9',
			exclude: ['/kept'],
		}),
	],
});
