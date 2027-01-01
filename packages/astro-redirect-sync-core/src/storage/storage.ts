/**
 * Where an integration keeps what it pulled from WordPress, so every instance of the site can read
 * it: Workers KV, Netlify Blobs, Redis, or memory for a single Node instance.
 *
 * The contract every adapter keeps, which `test/storage-contract.ts` checks:
 *
 * - **Keys** are 1–200 characters of `A–Z a–z 0–9 : . _ -`, other than `.` and `..`
 *   ({@link isStorageKey}), compared exactly (case counts). Adapters store them as they are, so
 *   nothing needs escaping, and refuse any other key with a `TypeError`. Workers KV refuses `.` and
 *   `..`, and file systems and unstorage read them as path segments, so no key is either.
 * - **Values** are strings, kept exactly. The rules of a large site are about 1 MB of JSON.
 * - `get()` of a key that was never set, or was deleted, gives `null`.
 * - `set()` replaces what was there. `delete()` of a key that isn't there is no error.
 * - `list(prefix)` gives every key that starts with `prefix`, in no particular order, however many
 *   pages the store takes to list them. An empty prefix lists every key.
 * - A store that fails rejects with its own error; callers keep what they already have.
 *
 * A store may be eventually consistent between locations (Workers KV takes up to 60 seconds), so
 * a reader can see a key late. Callers write a value before the key that points at it, and cope
 * with a key that isn't there yet.
 */
export interface Storage {
	/** The adapter's name, such as `memory`, for messages about it. */
	readonly name: string;
	get(key: string): Promise<string | null>;
	set(key: string, value: string): Promise<void>;
	delete(key: string): Promise<void>;
	list(prefix: string): Promise<string[]>;
}

/**
 * Runs `work` as a promise, so a refused key rejects like a store's error instead of throwing.
 * For the adapters; not exported from the package.
 */
export function later<T>(work: () => T | Promise<T>): Promise<T> {
	return new Promise((resolve) => {
		resolve(work());
	});
}

/** The longest key, in characters. */
export const MAX_STORAGE_KEY_LENGTH = 200;

const KEY_CHARACTERS = /^[A-Za-z0-9:._-]*$/;

/** Whether text is at most 200 characters of `A–Z a–z 0–9 : . _ -`: a key, or the start of one. */
function hasKeyCharacters(text: string): boolean {
	return text.length <= MAX_STORAGE_KEY_LENGTH && KEY_CHARACTERS.test(text);
}

/** Whether a key keeps the contract: 1–200 characters of `A–Z a–z 0–9 : . _ -`, not `.` or `..`. */
export function isStorageKey(key: string): boolean {
	return key !== '' && key !== '.' && key !== '..' && hasKeyCharacters(key);
}

/**
 * Refuses a key that doesn't keep the contract.
 *
 * @throws {TypeError}
 */
export function assertStorageKey(key: string): void {
	if (typeof key !== 'string' || !isStorageKey(key)) {
		throw new TypeError(
			`A storage key is 1–${String(MAX_STORAGE_KEY_LENGTH)} characters of A–Z, a–z, 0–9, ":", ".", "_" and "-", and not "." or "..": ${JSON.stringify(key)}`,
		);
	}
}

/**
 * Refuses a prefix that no key could start with. An empty prefix is allowed: it lists every key.
 * So are `.` and `..`, which keys such as `.a` start with.
 *
 * @throws {TypeError}
 */
export function assertStoragePrefix(prefix: string): void {
	if (typeof prefix !== 'string' || !hasKeyCharacters(prefix)) {
		throw new TypeError(
			`A storage prefix is up to ${String(MAX_STORAGE_KEY_LENGTH)} characters of A–Z, a–z, 0–9, ":", ".", "_" and "-": ${JSON.stringify(prefix)}`,
		);
	}
}
