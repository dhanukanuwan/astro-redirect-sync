// The integration as `astro add` writes it, with no options: the WordPress address comes from
// WPDOCTOR_WORDPRESS_URL when the site runs.
import node from '@astrojs/node';
import { defineConfig } from 'astro/config';
import redirectSync from '@wpdoctor/astro-redirect-sync';

export default defineConfig({
	adapter: node({ mode: 'standalone' }),
	integrations: [redirectSync()],
});
