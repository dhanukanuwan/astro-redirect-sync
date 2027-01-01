import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// The storage adapters' contract suite against real services: Redis, and Upstash's REST API through
// serverless-redis-http. `sh scripts/test-services.sh` starts them in Docker and runs this; CI uses
// service containers. Each file says which environment variables it needs, and fails without them.
export default defineConfig({
	resolve: {
		alias: {
			'@wpdoctor/astro-redirect-sync-core': fileURLToPath(
				new URL('packages/astro-redirect-sync-core/src/index.ts', import.meta.url),
			),
		},
	},
	test: {
		include: ['packages/*/test/**/*.services.test.ts'],
		// One database for every file: run them one at a time.
		fileParallelism: false,
		testTimeout: 30_000,
		hookTimeout: 30_000,
	},
});
