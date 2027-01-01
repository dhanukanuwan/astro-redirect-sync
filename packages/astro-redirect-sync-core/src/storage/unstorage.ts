/**
 * The `unstorage()` adapter: any unstorage driver, such as those behind Astro's session drivers.
 */
import { assertStorageKey, assertStoragePrefix, isStorageKey, later, type Storage } from './storage.js';

/**
 * The part of an unstorage driver the adapter uses: what a driver factory such as
 * `fsLiteDriver({ base })` from `unstorage/drivers/fs-lite` gives. It is described here, so the
 * core imports nothing from unstorage. Methods may answer at once or with a promise.
 */
export interface UnstorageDriverLike {
	name?: string | undefined;
	getItem(key: string, options?: Record<string, unknown>): unknown;
	setItem?: ((key: string, value: string, options: Record<string, unknown>) => unknown) | undefined;
	removeItem?: ((key: string, options: Record<string, unknown>) => unknown) | undefined;
	getKeys(base: string, options: Record<string, unknown>): string[] | Promise<string[]>;
}

/*
 * Keys are encoded before a driver sees them, because drivers read keys as paths: `:` separates
 * segments (`a::b` is `a:b`, a leading or trailing `:` is dropped), `.` and `..` are segments a
 * file system driver resolves or refuses, and a disk may not tell `a` from `A`. An encoded key is
 * one segment of `a–z 0–9 - _`:
 *
 * - `a–z`, `0–9` and `-` are kept.
 * - `A–Z` is `_` and the letter in lower case: `A` is `_a`.
 * - `_` is `__`, `:` is `_1` and `.` is `_2`.
 *
 * So `redirect-sync:Version` is `redirect-sync_1_version`. An encoded key is at most twice as
 * long; a file system driver needs it to fit a file name (255 bytes on most).
 */
const ESCAPES: Readonly<Record<string, string>> = { _: '__', ':': '_1', '.': '_2' };
const UNESCAPES: Readonly<Record<string, string>> = { _: '_', '1': ':', '2': '.' };

function encodeKey(key: string): string {
	return key.replace(/[A-Z_:.]/g, (character) => ESCAPES[character] ?? `_${character.toLowerCase()}`);
}

/** The key a driver's key encodes, or null if it isn't one of ours. */
function decodeKey(encoded: string): string | null {
	if (!/^(?:[a-z0-9-]|_[a-z12_])+$/.test(encoded)) {
		return null;
	}
	const key = encoded.replace(/_(.)/g, (_escape, character: string) => UNESCAPES[character] ?? character.toUpperCase());
	return isStorageKey(key) ? key : null;
}

function whatItIs(value: unknown): string {
	if (Array.isArray(value)) {
		return 'an array';
	}
	return typeof value === 'object' ? 'an object' : `a ${typeof value}`;
}

function hasMethods(value: unknown, methods: string[]): value is Record<string, unknown> {
	if (typeof value !== 'object' || value === null) {
		return false;
	}
	const object = value as Record<string, unknown>;
	return methods.every((method) => typeof object[method] === 'function');
}

/**
 * Keeps the store in an unstorage driver: one of unstorage's own, or a module behind Astro's
 * `sessionDrivers`. Pass the driver, not a storage from `createStorage()`:
 *
 *     import fsLiteDriver from 'unstorage/drivers/fs-lite';
 *     const storage = unstorage(fsLiteDriver({ base: '.redirects' }));
 *
 * - **Keys** are encoded into one segment of `a–z 0–9 - _` (see above), so the driver can't
 *   rewrite them, and decoded when listed. Keys that aren't ours, as when the driver's store is
 *   shared, are left out of `list()`.
 * - **Values** are read with the driver's `getItem()`, which gives text for most drivers. One
 *   that gives anything else, as unstorage's `upstash` driver does without
 *   `automaticDeserialization: false`, is refused when it does.
 * - `list()` asks the driver for every key and keeps those that start with the prefix, so it
 *   suits a store of a few keys, which is what the integrations keep.
 *
 * @throws {TypeError} When `driver` isn't an unstorage driver that can write.
 */
export function unstorage(driver: UnstorageDriverLike): Storage {
	if (hasMethods(driver, ['mount', 'unmount'])) {
		throw new TypeError(
			'unstorage() takes an unstorage driver, such as fsLiteDriver({ base }), not a storage from createStorage(): a storage reads JSON in values back as objects and numbers.',
		);
	}
	if (!hasMethods(driver, ['getItem', 'getKeys'])) {
		throw new TypeError(
			'unstorage() takes an unstorage driver, such as fsLiteDriver({ base }) from unstorage/drivers/fs-lite.',
		);
	}
	const { setItem, removeItem } = driver;
	const driverName = typeof driver.name === 'string' && driver.name !== '' ? driver.name : 'a driver without a name';
	if (typeof setItem !== 'function' || typeof removeItem !== 'function') {
		throw new TypeError(`unstorage() takes a driver that can write, and ${driverName} can't.`);
	}
	return {
		name: `unstorage (${driverName})`,
		get(key) {
			return later(async () => {
				assertStorageKey(key);
				const value = await driver.getItem(encodeKey(key), {});
				if (value === null || value === undefined) {
					return null;
				}
				if (typeof value !== 'string') {
					throw new TypeError(
						`The unstorage driver ${driverName} gave ${whatItIs(value)} for ${key}, not text: it parses values. Make it give text, or use the store's own adapter.`,
					);
				}
				return value;
			});
		},
		set(key, value) {
			return later(async () => {
				assertStorageKey(key);
				await setItem.call(driver, encodeKey(key), value, {});
			});
		},
		delete(key) {
			return later(async () => {
				assertStorageKey(key);
				await removeItem.call(driver, encodeKey(key), {});
			});
		},
		list(prefix) {
			return later(async () => {
				assertStoragePrefix(prefix);
				const keys = await driver.getKeys('', {});
				return keys.flatMap((encoded) => {
					const key = decodeKey(encoded);
					return key?.startsWith(prefix) ? [key] : [];
				});
			});
		},
	};
}
