// No adapter: a static site. The integration adds no route and no middleware, and says so; the
// runtime module still works in prerendered pages.
import { defineConfig } from 'astro/config';
import redirectSync from '@wpdoctor/astro-redirect-sync';

export default defineConfig({
	integrations: [redirectSync({ wordpressUrl: process.env.FIXTURE_WORDPRESS_URL ?? 'http://127.0.0.1:9' })],
});
