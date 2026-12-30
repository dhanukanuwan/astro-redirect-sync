import { defineConfig } from 'vitest/config';

export default defineConfig({
	test: {
		include: ['packages/*/test/**/*.test.ts', 'parity/test/**/*.test.mjs'],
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
