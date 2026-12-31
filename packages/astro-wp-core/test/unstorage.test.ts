import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStorage, type Driver } from 'unstorage';
import fsLite from 'unstorage/drivers/fs-lite';
import memory from 'unstorage/drivers/memory';
import { afterAll, describe, expect, test } from 'vitest';
import { unstorage, type Storage, type UnstorageDriverLike } from '../src/index.js';
import { storageContract } from './storage-contract.js';

// unstorage's driver modules declare their types with import(".."), a folder, which ESM resolution
// can't follow, so they arrive untyped. Typed here with unstorage's own Driver.
const memoryDriver = memory as unknown as () => Driver;
const fsLiteDriver = fsLite as unknown as (options: { base: string }) => Driver;

const folder = await mkdtemp(join(tmpdir(), 'wpdoctor-unstorage-'));
let bases = 0;

afterAll(async () => {
	await rm(folder, { recursive: true, force: true });
});

storageContract('unstorage() with the memory driver', () => ({ storage: unstorage(memoryDriver()) }));

storageContract(
	'unstorage() with the fs-lite driver',
	() => {
		// A folder of its own for each test; two drivers on one folder are two instances of a site.
		bases += 1;
		const base = join(folder, `contract-${String(bases)}`);
		return {
			storage: unstorage(fsLiteDriver({ base })),
			twin: { ...unstorage(fsLiteDriver({ base })), name: 'unstorage (fs-lite, twin)' },
			cleanup: () => rm(base, { recursive: true, force: true }),
		};
	},
	{ shared: true },
);

/** A driver that records the keys it is handed, and gives back what it is told to. */
function recordingDriver(stored: Record<string, unknown> = {}): UnstorageDriverLike & { calls: string[] } {
	const calls: string[] = [];
	return {
		name: 'recording',
		calls,
		getItem(key) {
			calls.push(`getItem ${key}`);
			return stored[key];
		},
		setItem(key, value) {
			calls.push(`setItem ${key}`);
			stored[key] = value;
		},
		removeItem(key) {
			calls.push(`removeItem ${key}`);
			// eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- a fake store keyed by the keys it is handed
			delete stored[key];
		},
		getKeys(base) {
			calls.push(`getKeys ${JSON.stringify(base)}`);
			return Object.keys(stored);
		},
	};
}

describe('unstorage()', () => {
	test('is named after the driver', () => {
		expect(unstorage(memoryDriver()).name).toBe('unstorage (memory)');
		expect(unstorage({ ...recordingDriver(), name: undefined }).name).toBe('unstorage (a driver without a name)');
	});

	test("takes unstorage's own drivers as they are", () => {
		// Compiles only while unstorage's Driver fits UnstorageDriverLike.
		const fromDriver: (driver: Driver) => Storage = unstorage;
		expect(fromDriver).toBe(unstorage);
	});

	test('hands the driver one segment of a–z 0–9 - _ for every key, and decodes the keys it lists', async () => {
		const driver = recordingDriver();
		const storage = unstorage(driver);
		await storage.set('redirect-sync:Version', 'abc');
		await storage.set('a_b..c', 'dots');
		expect(await storage.get('redirect-sync:Version')).toBe('abc');
		expect(await storage.list('')).toEqual(['redirect-sync:Version', 'a_b..c']);
		await storage.delete('a_b..c');
		expect(driver.calls).toEqual([
			'setItem redirect-sync_1_version',
			'setItem a__b_2_2c',
			'getItem redirect-sync_1_version',
			'getKeys ""',
			'removeItem a__b_2_2c',
		]);
	});

	test('keeps keys apart on a disk that folds case, and away from path segments', async () => {
		const base = join(folder, 'segments');
		const storage = unstorage(fsLiteDriver({ base }));
		for (const key of ['a', 'A', 'a::b', ':a:', '.:..:.', 'x:..']) {
			await storage.set(key, key);
		}
		for (const key of ['a', 'A', 'a::b', ':a:', '.:..:.', 'x:..']) {
			expect(await storage.get(key)).toBe(key);
		}
		// One file each, all in the base folder.
		expect(await readdir(base)).toHaveLength(6);
	});

	test("leaves keys that aren't its own out of the list", async () => {
		const storage = unstorage(
			recordingDriver({
				'session:3f2a': '{}',
				UPPER: '',
				_3: '',
				a_: '',
				_2: '',
				_2_2: '',
				'redirect-sync_1version': 'ours',
			}),
		);
		expect(await storage.list('')).toEqual(['redirect-sync:version']);
	});

	test.each([
		['an object', { version: 'abc' }, 'an object'],
		['a number', 42, 'a number'],
		['an array', ['abc'], 'an array'],
		['a boolean', true, 'a boolean'],
	])('refuses a driver that gives %s for a value', async (_name, value, said) => {
		const storage = unstorage(recordingDriver({ version: value }));
		await expect(storage.get('version')).rejects.toThrow(
			new TypeError(
				`The unstorage driver recording gave ${said} for version, not text: it parses values. Make it give text, or use the store's own adapter.`,
			),
		);
	});

	test('reads undefined from a driver as a key that is not there', async () => {
		expect(await unstorage(recordingDriver()).get('version')).toBeNull();
	});

	test('refuses a storage from createStorage()', () => {
		expect(() => unstorage(createStorage())).toThrow(
			new TypeError(
				'unstorage() takes an unstorage driver, such as fsLiteDriver({ base }), not a storage from createStorage(): a storage reads JSON in values back as objects and numbers.',
			),
		);
	});

	test.each([
		['undefined', undefined],
		['a driver name', 'fs-lite'],
		['an object without getKeys', { getItem: () => null }],
	])('refuses %s', (_name, value) => {
		expect(() => unstorage(value as unknown as UnstorageDriverLike)).toThrow(
			new TypeError(
				'unstorage() takes an unstorage driver, such as fsLiteDriver({ base }) from unstorage/drivers/fs-lite.',
			),
		);
	});

	test("refuses a driver that can't write", () => {
		expect(() => unstorage({ ...recordingDriver(), setItem: undefined })).toThrow(
			new TypeError("unstorage() takes a driver that can write, and recording can't."),
		);
		expect(() => unstorage({ ...recordingDriver(), removeItem: undefined, name: '' })).toThrow(
			new TypeError("unstorage() takes a driver that can write, and a driver without a name can't."),
		);
	});

	test('refuses a key before the driver sees it, and passes its errors on', async () => {
		const driver = recordingDriver();
		const storage = unstorage({
			...driver,
			getItem: () => Promise.reject(new Error('driver down')),
		});
		await expect(storage.get('rules/1')).rejects.toThrow(TypeError);
		await expect(storage.set('', 'x')).rejects.toThrow(TypeError);
		await expect(storage.delete('..')).rejects.toThrow(TypeError);
		await expect(storage.list('a b')).rejects.toThrow(TypeError);
		expect(driver.calls).toEqual([]);
		await expect(storage.get('version')).rejects.toThrow('driver down');
	});
});
