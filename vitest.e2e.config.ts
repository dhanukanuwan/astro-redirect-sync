import { defineConfig } from 'vitest/config';

// The e2e suite: an example site and WordPress in wp-env. Run it with `pnpm e2e <site>`
// (e2e/run.mjs), which starts both first; on its own it has nothing to talk to.
export default defineConfig({
	test: {
		include: ['e2e/**/*.test.mjs'],
		// One site and one WordPress, whose rules each test changes in turn.
		fileParallelism: false,
		testTimeout: 60_000,
		hookTimeout: 60_000,
	},
});
