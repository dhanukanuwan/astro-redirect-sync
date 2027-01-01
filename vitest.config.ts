import { fileURLToPath } from 'node:url';
import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
	resolve: {
		// Tests run on the core's source, so they never see a stale build. The package smoke test
		// covers the packages as built and packed.
		alias: {
			'@wpdoctor/astro-redirect-sync-core': fileURLToPath(
				new URL('packages/astro-redirect-sync-core/src/index.ts', import.meta.url),
			),
			// Only an Astro build has these two: the integration writes the first, Astro gives the second.
			'virtual:@wpdoctor/astro-redirect-sync/config': fileURLToPath(
				new URL('packages/astro-redirect-sync/test/stubs/runtime-config.ts', import.meta.url),
			),
			'astro:env/server': fileURLToPath(
				new URL('packages/astro-redirect-sync/test/stubs/astro-env-server.ts', import.meta.url),
			),
			// Only workerd has it; the Workers KV entrypoint's test fills in the stub's bindings.
			'cloudflare:workers': fileURLToPath(
				new URL('packages/astro-redirect-sync/test/stubs/cloudflare-workers.ts', import.meta.url),
			),
		},
	},
	test: {
		include: ['packages/*/test/**/*.test.ts', 'parity/test/**/*.test.mjs', 'benchmark/test/**/*.test.mjs'],
		// Tests against real services (Redis) run apart: vitest.services.config.ts.
		exclude: [...configDefaults.exclude, '**/*.services.test.ts'],
		coverage: {
			provider: 'v8',
			include: ['packages/*/src/**/*.ts', 'parity/lib/**/*.mjs', 'benchmark/lib/**/*.mjs'],
			reporter: ['text', 'json-summary'],
			thresholds: {
				lines: 90,
				branches: 90,
			},
		},
	},
});
