// The example sites the e2e suite runs against, and the WordPress it runs them with.

/** The e2e wp-env (.wp-env.e2e.json), as this machine reaches it. */
export const WORDPRESS_URL = 'http://localhost:8892';

/**
 * Each site: its folder, its address as WordPress's frontend URL (a *.localhost host, which
 * e2e/wordpress/frontends.php sends to this machine), its address as the suite reaches it, and how
 * to serve its build on a host.
 */
export const SITES = {
	node: {
		dir: 'examples/astro-node',
		frontend: 'http://node.localhost:4321',
		local: 'http://127.0.0.1:4321',
		serve: {
			command: process.execPath,
			args: () => ['dist/server/entry.mjs'],
			env: (host) => ({ HOST: host, PORT: '4321' }),
		},
	},
};
