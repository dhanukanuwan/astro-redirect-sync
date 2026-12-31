/**
 * The `memory()` adapter: a store inside this one process.
 */
import { assertStorageKey, assertStoragePrefix, type Storage } from './storage.js';

/** Runs `work` as a promise, so a refused key rejects like a store's error instead of throwing. */
function later<T>(work: () => T): Promise<T> {
	return new Promise((resolve) => {
		resolve(work());
	});
}

/**
 * Keeps everything in this process's memory, so nothing survives a restart and nothing is shared
 * with other processes. Right for one Node server: the notify updates it directly. With several
 * instances, only the one that gets the notify learns of it, so set the integration's
 * `pollInterval`, or use a shared store such as Redis.
 *
 * Each call makes a new, empty store.
 */
export function memory(): Storage {
	const values = new Map<string, string>();
	return {
		name: 'memory',
		get(key) {
			return later(() => {
				assertStorageKey(key);
				return values.get(key) ?? null;
			});
		},
		set(key, value) {
			return later(() => {
				assertStorageKey(key);
				values.set(key, value);
			});
		},
		delete(key) {
			return later(() => {
				assertStorageKey(key);
				values.delete(key);
			});
		},
		list(prefix) {
			return later(() => {
				assertStoragePrefix(prefix);
				return [...values.keys()].filter((key) => key.startsWith(prefix));
			});
		},
	};
}
