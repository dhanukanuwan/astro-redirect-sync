import { describe, expect, test } from 'vitest';
import { assertStorageKey, assertStoragePrefix, isStorageKey, memory } from '../src/index.js';
import { storageContract, type StorageUnderTest } from './storage-contract.js';

storageContract('memory()', () => ({ storage: memory() }));

// The contract suite run on a store that shares its data, as Redis or Workers KV will: two
// handles on one memory store. It checks the suite's own shared test, before a real shared
// adapter depends on it.
storageContract(
	'two handles on one memory() store',
	(): StorageUnderTest => {
		const storage = memory();
		return { storage, twin: { ...storage, name: 'memory (twin)' } };
	},
	{ shared: true },
);

describe('memory()', () => {
	test('each call makes a store of its own', async () => {
		const first = memory();
		const second = memory();
		await first.set('version', 'abc');
		expect(await second.get('version')).toBeNull();
	});

	test('is named memory', () => {
		expect(memory().name).toBe('memory');
	});
});

describe('the key rules', () => {
	test('isStorageKey', () => {
		expect(isStorageKey('rules:0123abcd')).toBe(true);
		expect(isStorageKey('')).toBe(false);
		expect(isStorageKey('rules/1')).toBe(false);
	});

	test('assertStorageKey says what a key may be', () => {
		expect(() => {
			assertStorageKey('rules/1');
		}).toThrow(
			'A storage key is 1–200 characters of A–Z, a–z, 0–9, ":", ".", "_" and "-", and not "." or "..": "rules/1"',
		);
	});

	test('assertStorageKey refuses what is not a string', () => {
		expect(() => {
			assertStorageKey(42 as unknown as string);
		}).toThrow(TypeError);
	});

	test('isStorageKey refuses . and .., not keys with dots', () => {
		expect(isStorageKey('.')).toBe(false);
		expect(isStorageKey('..')).toBe(false);
		expect(isStorageKey('...')).toBe(true);
		expect(isStorageKey('.a')).toBe(true);
	});

	test('assertStoragePrefix allows an empty prefix, and . and ..', () => {
		for (const prefix of ['', '.', '..']) {
			expect(() => {
				assertStoragePrefix(prefix);
			}).not.toThrow();
		}
	});

	test('assertStoragePrefix says what a prefix may be', () => {
		expect(() => {
			assertStoragePrefix('a b');
		}).toThrow('A storage prefix is up to 200 characters of A–Z, a–z, 0–9, ":", ".", "_" and "-": "a b"');
		expect(() => {
			assertStoragePrefix(42 as unknown as string);
		}).toThrow(TypeError);
	});
});
