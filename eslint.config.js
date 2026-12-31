// ESLint flat config for the TypeScript packages, their tests and the Node scripts.
//
// Typed linting runs on TypeScript 6, installed as `typescript`, because typescript-eslint
// does not support TypeScript 7 yet. The packages are built with TypeScript 7 (`tsc` from
// `@typescript/native`). See https://typescript-eslint.io/users/dependency-versions/.

import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default defineConfig(
	{
		// A disable comment that no longer silences anything is an error, so stale ones go.
		linterOptions: { reportUnusedDisableDirectives: 'error' },
	},

	globalIgnores([
		'**/dist/',
		'**/coverage/',
		'**/node_modules/',
		'**/vendor/',
		'**/.astro/',
		'**/.cloudflare/',
		'parity/out/',
		'e2e/.plugin/',
	]),

	// Package sources and tests: full type-checked rule sets.
	{
		files: ['packages/*/src/**/*.ts', 'packages/*/test/**/*.ts'],
		extends: [js.configs.recommended, tseslint.configs.strictTypeChecked, tseslint.configs.stylisticTypeChecked],
		languageOptions: {
			parserOptions: {
				projectService: true,
				tsconfigRootDir: import.meta.dirname,
			},
		},
	},

	// Node scripts, root config files and the example sites: plain JavaScript, or TypeScript outside
	// any package's tsconfig, so they get the untyped rules.
	{
		files: ['**/*.{js,mjs,cjs}', '*.ts', 'examples/*/*.ts', 'examples/*/src/**/*.ts'],
		extends: [js.configs.recommended, tseslint.configs.strict, tseslint.configs.stylistic],
		languageOptions: {
			globals: globals.node,
		},
	},

	// Turns off rules that conflict with Prettier. Must stay last.
	prettier,
);
