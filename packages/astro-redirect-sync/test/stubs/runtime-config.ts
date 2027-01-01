// Stands in for the integration's virtual module, which only an Astro build has.
import { memory } from '@wpdoctor/astro-redirect-sync-core';
import type { StorageContext } from '../../src/storage/descriptor.js';
import type { RuntimeSettings } from '../../src/runtime/settings.js';

/** The store the runtime module makes: tests can seed it. */
export const stubStorage = memory();

export const settings: RuntimeSettings = {
	wordpressUrl: 'https://cms.example.com',
	exclude: [{ path: '/_astro' }, { path: '/_wpdoctor/redirect-sync' }],
	forwardQueryOnMiss: false,
	redirectBy: 'redirection',
	checkInterval: 30,
	// As the frontend the contract's answers are for.
	trailingSlash: 'always',
};

/** What the runtime gave the storage module, once it made the store. */
export const made: { config?: unknown; context?: StorageContext } = {};

export const storage = {
	descriptor: { entrypoint: 'stub-storage', config: { name: 'stub' } },
	factory: (config: unknown, context: StorageContext) => {
		made.config = config;
		made.context = context;
		return stubStorage;
	},
};
