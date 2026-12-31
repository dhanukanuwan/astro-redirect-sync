// middleware: false: the site places redirectMiddleware() in its own sequence().
import node from '@astrojs/node';
import { defineConfig } from 'astro/config';
import redirectSync from '@wpdoctor/astro-redirect-sync';

export default defineConfig({
	output: 'server',
	adapter: node({ mode: 'standalone' }),
	integrations: [
		redirectSync({
			wordpressUrl: process.env.FIXTURE_WORDPRESS_URL ?? 'http://127.0.0.1:9',
			middleware: false,
			redirectBy: 'fixture',
		}),
	],
});
