/**
 * How the `storage` option crosses from `astro.config.mjs`, which runs in Node at build time, to
 * the server bundle, which may run in a Worker or a function: as a descriptor, the way Astro's
 * session drivers do. The descriptor names a module; the bundle imports that module, and its
 * default export makes the store at runtime from the descriptor's `config`.
 */
import { unstorage, type Storage } from '@wpdoctor/astro-redirect-sync-core';

/** Where the store comes from: what the `storage` option takes. */
export interface StorageDescriptor {
	/**
	 * The module that makes the store: a package import, such as
	 * `@wpdoctor/astro-redirect-sync/storage/redis`, or a file of the site's own, relative to the
	 * project's root. Its default export is a {@link StorageFactory}, or an unstorage driver factory
	 * when `type` is `unstorage`.
	 */
	entrypoint: string | URL;
	/**
	 * What the module is given. It is written into the server bundle as JSON, so it never holds
	 * credentials: a module reads those from the environment.
	 */
	config?: Record<string, unknown> | undefined;
	/** `unstorage`: the module's default export is an unstorage driver factory. */
	type?: 'storage' | 'unstorage' | undefined;
}

/** What the runtime gives a storage module besides its `config`. */
export interface StorageContext {
	/** A server environment variable, read at runtime, or undefined if it isn't set. */
	env: (name: string) => string | undefined;
}

/**
 * The default export of a storage module: makes the store from the descriptor's `config`. Called
 * once per server instance, the first time the store is needed.
 */
export type StorageFactory<Config = Record<string, unknown>> = (
	config: Config,
	context: StorageContext,
) => Storage | Promise<Storage>;

function isStorage(value: unknown): value is Storage {
	if (typeof value !== 'object' || value === null) {
		return false;
	}
	const object = value as Record<string, unknown>;
	return (
		typeof object.name === 'string' &&
		['get', 'set', 'delete', 'list'].every((method) => typeof object[method] === 'function')
	);
}

function describe(value: unknown): string {
	if (value === null || value === undefined) {
		return String(value);
	}
	return typeof value === 'object' ? 'an object without the name, get, set, delete and list of a store' : typeof value;
}

/**
 * Makes the store a descriptor names, from the default export of its module.
 *
 * @throws {TypeError} When the module has no factory, or its factory gives something that isn't a
 *   store. A factory's own errors, such as a missing environment variable, are passed on.
 */
export async function createStorage(
	descriptor: StorageDescriptor,
	factory: unknown,
	context: StorageContext,
): Promise<Storage> {
	const where = String(descriptor.entrypoint);
	if (typeof factory !== 'function') {
		throw new TypeError(`The storage module ${where} has no default export that makes a store.`);
	}
	const config = descriptor.config ?? {};
	if (descriptor.type === 'unstorage') {
		const driver = await (factory as (options: Record<string, unknown>) => unknown)(config);
		return unstorage(driver as Parameters<typeof unstorage>[0]);
	}
	const storage: unknown = await (factory as StorageFactory)(config, context);
	if (!isStorage(storage)) {
		throw new TypeError(`The storage module ${where} gave ${describe(storage)}, not a store.`);
	}
	return storage;
}
