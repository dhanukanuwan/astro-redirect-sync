import { fileURLToPath } from 'node:url';
import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
	resolve: {
		// Tests run on the core's source, so they never see a stale build. The package smoke test
		// covers the packages as built and packed.
		alias: {
			'@wpdoctor/astro-wp-core': fileURLToPath(new URL('packages/astro-wp-core/src/index.ts', import.meta.url)),
		},
	},
	test: {
		include: ['packages/*/test/**/*.test.ts', 'parity/test/**/*.test.mjs'],
		// Tests against real services (Redis) run apart: vitest.services.config.ts.
		exclude: [...configDefaults.exclude, '**/*.services.test.ts'],
		coverage: {
			provider: 'v8',
			include: ['packages/*/src/**/*.ts', 'parity/lib/**/*.mjs'],
			reporter: ['text', 'json-summary'],
			thresholds: {
				lines: 90,
				branches: 90,
			},
		},
	},
});
