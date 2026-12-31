// The example sites the e2e suite runs against, and the WordPress it runs them with.
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** The e2e wp-env (.wp-env.e2e.json), as this machine reaches it. */
export const WORDPRESS_URL = 'http://localhost:8892';

/** The secret .wp-env.e2e.json gives WordPress as WPDOCTOR_SECRET. Test data, used nowhere else. */
export const SECRET = 'e2e-secret-not-for-production-0123456789abcdef0123456789abcdef';

/**
 * Each site: its folder; its address as WordPress's frontend URL (a *.localhost host, which
 * e2e/wordpress/frontends.php sends to this machine); its address as the suite reaches it; what
 * to get ready before it is served, if anything; how to serve its build on a host; and, for a site
 * with Workers KV, the binding.
 */
export const SITES = {
	node: {
		dir: 'examples/astro-node',
		frontend: 'http://node.localhost:4321',
		local: 'http://127.0.0.1:4321',
		serve: {
			command: process.execPath,
			args: () => ['dist/server/entry.mjs'],
			env: (host) => ({ HOST: host, PORT: '4321', WPDOCTOR_SECRET: SECRET }),
		},
	},
	cloudflare: {
		dir: 'examples/astro-cloudflare',
		frontend: 'http://cloudflare.localhost:4322',
		local: 'http://127.0.0.1:4322',
		kv: 'REDIRECTS',
		// The secret from .dev.vars, as `astro preview` reads it, and an empty KV namespace.
		prepare: (dir) => {
			writeFileSync(join(dir, '.dev.vars'), `WPDOCTOR_SECRET=${SECRET}\n`);
			rmSync(join(dir, '.cloudflare/state'), { recursive: true, force: true });
		},
		serve: {
			// workerd, through Astro's preview. --ignore-lock keeps it in the foreground, where Astro
			// would otherwise move it to the background when it thinks an agent runs it.
			command: process.execPath,
			args: (host) => [
				'node_modules/astro/bin/astro.mjs',
				'preview',
				'--ignore-lock',
				'--port',
				'4322',
				'--host',
				host,
			],
			env: () => ({}),
		},
	},
};
