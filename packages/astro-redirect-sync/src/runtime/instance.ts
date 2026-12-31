/**
 * This server instance's runtime, made once from what the integration wrote into the bundle. Only
 * a build with the integration can load it: the settings come from its virtual module, and the
 * secret from `astro:env/server`.
 */
import { getSecret } from 'astro:env/server';
import { settings, storage } from 'virtual:@wpdoctor/astro-redirect-sync/config';
import { createStorage, type StorageDescriptor } from '../storage/descriptor.js';
import { createRuntime } from './runtime.js';
import { WORDPRESS_URL_VARIABLE, type RuntimeSettings } from './settings.js';
import { SECRET_VARIABLE } from './sync.js';

export const runtime = createRuntime({
	settings: settings as RuntimeSettings,
	storage: () =>
		createStorage(storage.descriptor as StorageDescriptor, storage.factory, { env: (name) => getSecret(name) }),
	secret: () => getSecret(SECRET_VARIABLE),
	wordpressUrl: () => getSecret(WORDPRESS_URL_VARIABLE),
});
