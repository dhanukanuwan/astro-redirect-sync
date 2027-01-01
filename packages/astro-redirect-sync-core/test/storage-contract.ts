/**
 * The storage contract, as tests every adapter must pass (see `src/storage/storage.ts`).
 *
 * An adapter's test file calls `storageContract()` with a function that gives a new, empty store
 * for each test, and how to clean it up:
 *
 *     storageContract('memory()', () => ({ storage: memory() }));
 *
 * A store that instances of a site share, such as Redis, passes `{ shared: true }` and gives a
 * `twin` too: a second handle on the same data, as another instance would have it.
 */
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { MAX_STORAGE_KEY_LENGTH, type Storage } from '../src/index.js';

export interface StorageUnderTest {
	/** A new, empty store. */
	storage: Storage;
	/** Another handle on the same data. Required for a shared store. */
	twin?: Storage | undefined;
	/** Removes what the test left behind. */
	cleanup?: (() => Promise<void>) | undefined;
}

/**
 * Text that a store could mangle: white space at either end, escapes, line ends, quotes, and
 * characters outside ASCII.
 */
const AWKWARD_VALUE = [
	' a leading space',
	'{"source":"/caf\\u00e9/","target":"/café/"}',
	'tab\there',
	'CR LF\r\nLF\nCR\r',
	`quotes " ' \` and a backslash \\`,
	'line separator \u2028 paragraph separator \u2029',
	'zero-width no-break space \ufeff in the middle',
	'emoji 🚀 and a flag 🇸🇪',
	'中文 العربية עברית',
	'*?[]{}% $1 \\1',
	'and a trailing newline\n',
].join('\n');

/** About 2 MB, twice what the rules of a large site come to. */
function largeValue(): string {
	const rule = '{"id":1,"source":"/old/","key":"/old","target":"/new/ü","status":301},';
	return `[${rule.repeat(Math.ceil((2 * 1024 * 1024) / rule.length))}]`;
}

function sorted(keys: string[]): string[] {
	return [...keys].sort();
}

export interface ContractOptions {
	/** Instances of a site share the store, so the twin's writes must show. Default: false. */
	shared?: boolean;
	/**
	 * Whether the store under test keeps `a` and `A` apart. Default: true, and every adapter must,
	 * because every store it is made for does. Only a local stand-in that keeps each key in a file
	 * on a case-insensitive disk (macOS, Windows) may pass false, and only after checking the disk.
	 */
	caseSensitive?: boolean;
}

export function storageContract(
	name: string,
	setup: () => StorageUnderTest | Promise<StorageUnderTest>,
	{ shared = false, caseSensitive = true }: ContractOptions = {},
): void {
	describe(`${name} keeps the storage contract`, () => {
		let current: StorageUnderTest;
		let storage: Storage;

		beforeEach(async () => {
			current = await setup();
			storage = current.storage;
		});

		afterEach(async () => {
			await current.cleanup?.();
		});

		test('has a name', () => {
			expect(typeof storage.name).toBe('string');
			expect(storage.name).not.toBe('');
		});

		test('starts empty', async () => {
			expect(await storage.list('')).toEqual([]);
		});

		describe('get and set', () => {
			test('a key never set reads null', async () => {
				expect(await storage.get('version')).toBeNull();
			});

			test('a value set reads back', async () => {
				await storage.set('version', 'abc');
				expect(await storage.get('version')).toBe('abc');
			});

			test('set replaces the value', async () => {
				await storage.set('version', 'first');
				await storage.set('version', 'second');
				expect(await storage.get('version')).toBe('second');
				expect(await storage.list('')).toEqual(['version']);
			});

			test('an empty value reads back empty, not null', async () => {
				await storage.set('empty', '');
				expect(await storage.get('empty')).toBe('');
			});

			test('values are kept exactly', async () => {
				await storage.set('awkward', AWKWARD_VALUE);
				expect(await storage.get('awkward')).toBe(AWKWARD_VALUE);
			});

			test('a value of about 2 MB is kept', async () => {
				const value = largeValue();
				await storage.set('rules:large', value);
				expect(await storage.get('rules:large')).toBe(value);
			});

			test('keys are compared exactly: one is not another with more', async () => {
				await storage.set('rules:a', 'short');
				await storage.set('rules:a1', 'longer');
				expect(await storage.get('rules:a')).toBe('short');
				expect(await storage.get('rules:a1')).toBe('longer');
				expect(await storage.get('rules:')).toBeNull();
			});

			if (caseSensitive) {
				test('keys are compared exactly: case counts', async () => {
					await storage.set('rules:a', 'lower');
					await storage.set('rules:A', 'upper');
					expect(await storage.get('rules:a')).toBe('lower');
					expect(await storage.get('rules:A')).toBe('upper');
					expect(await storage.get('RULES:a')).toBeNull();
					expect(sorted(await storage.list('rules:'))).toEqual(['rules:A', 'rules:a']);
				});
			}

			test('every character keys may have', async () => {
				const key = 'AZaz09:._-';
				await storage.set(key, 'all');
				expect(await storage.get(key)).toBe('all');
				expect(await storage.list('')).toEqual([key]);
			});

			test('keys of dots, other than . and ..', async () => {
				for (const key of ['...', '.a', 'a.', '.:.']) {
					await storage.set(key, key);
				}
				for (const key of ['...', '.a', 'a.', '.:.']) {
					expect(await storage.get(key)).toBe(key);
				}
			});

			test(`a key of ${String(MAX_STORAGE_KEY_LENGTH)} characters`, async () => {
				const key = `rules:${'a'.repeat(MAX_STORAGE_KEY_LENGTH - 'rules:'.length)}`;
				await storage.set(key, 'long');
				expect(await storage.get(key)).toBe('long');
			});

			test('sets of different keys at once all land', async () => {
				const keys = Array.from({ length: 20 }, (_, index) => `rules:${String(index)}`);
				await Promise.all(keys.map((key) => storage.set(key, `value ${key}`)));
				expect(await Promise.all(keys.map((key) => storage.get(key)))).toEqual(keys.map((key) => `value ${key}`));
			});
		});

		describe('delete', () => {
			test('removes the key', async () => {
				await storage.set('version', 'abc');
				await storage.delete('version');
				expect(await storage.get('version')).toBeNull();
				expect(await storage.list('')).toEqual([]);
			});

			test('leaves the other keys alone', async () => {
				await storage.set('rules:1', 'one');
				await storage.set('rules:10', 'ten');
				await storage.delete('rules:1');
				expect(await storage.get('rules:10')).toBe('ten');
			});

			test('of a key that is not there is no error', async () => {
				await expect(storage.delete('never-set')).resolves.toBeUndefined();
			});

			test('then set again', async () => {
				await storage.set('version', 'first');
				await storage.delete('version');
				await storage.set('version', 'again');
				expect(await storage.get('version')).toBe('again');
			});
		});

		describe('list', () => {
			beforeEach(async () => {
				for (const key of ['version', 'rules.v1', 'rules.v1:a', 'rules.v2', 'rulesXv1', 'other:rules.v1']) {
					await storage.set(key, key);
				}
			});

			test('gives the keys that start with the prefix, the prefix itself included', async () => {
				expect(sorted(await storage.list('rules.v1'))).toEqual(['rules.v1', 'rules.v1:a']);
			});

			test('takes the prefix as it is: a dot is a dot', async () => {
				expect(sorted(await storage.list('rules.'))).toEqual(['rules.v1', 'rules.v1:a', 'rules.v2']);
			});

			test('an empty prefix gives every key', async () => {
				expect(sorted(await storage.list(''))).toEqual(
					sorted(['version', 'rules.v1', 'rules.v1:a', 'rules.v2', 'rulesXv1', 'other:rules.v1']),
				);
			});

			test('a prefix of dots', async () => {
				await storage.set('.a', '');
				await storage.set('..b', '');
				expect(sorted(await storage.list('.'))).toEqual(['..b', '.a']);
				expect(await storage.list('..')).toEqual(['..b']);
			});

			test('a prefix no key has gives nothing', async () => {
				expect(await storage.list('missing')).toEqual([]);
			});

			test('a deleted key is gone from the list', async () => {
				await storage.delete('rules.v1:a');
				expect(await storage.list('rules.v1')).toEqual(['rules.v1']);
			});

			// 1,001 writes: Miniflare's KV took up to 9 s for them on a slow CI runner.
			test('gives every key, past the first page of any store', { timeout: 30_000 }, async () => {
				const keys = Array.from({ length: 1001 }, (_, index) => `many:${String(index).padStart(4, '0')}`);
				await Promise.all(keys.map((key) => storage.set(key, '')));
				expect(sorted(await storage.list('many:'))).toEqual(keys);
			});
		});

		describe('keys outside the contract', () => {
			const invalid = [
				['empty', ''],
				['only a dot', '.'],
				['only two dots', '..'],
				['a space', 'rules v1'],
				['a slash', 'rules/v1'],
				['a wildcard', 'rules*'],
				['a letter outside ASCII', 'règles'],
				['a newline', 'rules\n'],
				[`over ${String(MAX_STORAGE_KEY_LENGTH)} characters`, 'a'.repeat(MAX_STORAGE_KEY_LENGTH + 1)],
			];

			test.each(invalid)('with %s are refused', async (_name, key) => {
				await expect(storage.get(key)).rejects.toThrow(TypeError);
				await expect(storage.set(key, 'x')).rejects.toThrow(TypeError);
				await expect(storage.delete(key)).rejects.toThrow(TypeError);
				expect(await storage.list('')).toEqual([]);
			});

			// An empty prefix lists every key, and keys such as `.a` start with `.` or `..`.
			const invalidPrefixes = invalid.filter(([, key]) => key !== '' && key !== '.' && key !== '..');

			test.each(invalidPrefixes)('a prefix with %s is refused', async (_name, prefix) => {
				await expect(storage.list(prefix)).rejects.toThrow(TypeError);
			});
		});

		if (shared) {
			describe('shared between instances', () => {
				test('what one handle writes, the other reads, lists and deletes', async () => {
					const { twin } = current;
					if (twin === undefined) {
						throw new Error(`${name} is shared, so its setup must give a twin`);
					}
					await storage.set('version', 'abc');
					expect(await twin.get('version')).toBe('abc');
					expect(await twin.list('')).toEqual(['version']);
					await twin.delete('version');
					expect(await storage.get('version')).toBeNull();
				});
			});
		}
	});
}
