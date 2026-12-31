// The integration with the options and trailingSlash the tests give, to see them refused.
import node from '@astrojs/node';
import { defineConfig } from 'astro/config';
import redirectSync from '@wpdoctor/astro-redirect-sync';

export default defineConfig({
	output: 'server',
	trailingSlash: process.env.FIXTURE_TRAILING_SLASH ?? 'ignore',
	adapter: node({ mode: 'standalone' }),
	integrations: [redirectSync(JSON.parse(process.env.FIXTURE_OPTIONS ?? '{}'))],
});
