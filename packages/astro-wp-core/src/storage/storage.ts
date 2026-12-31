/**
 * Where an integration keeps what it pulled from WordPress, so every instance of the site can read
 * it: Workers KV, Netlify Blobs, Redis, or memory for a single Node instance.
 *
 * The contract every adapter keeps, which `test/storage-contract.ts` checks:
 *
 * - **Keys** are 1–200 characters of `A–Z a–z 0–9 : . _ -` ({@link isStorageKey}), compared
 *   exactly (case counts). Adapters store them as they are, so nothing needs escaping, and refuse
 *   any other key with a `TypeError`.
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

/** The longest key, in characters. */
export const MAX_STORAGE_KEY_LENGTH = 200;

const KEY_CHARACTERS = /^[A-Za-z0-9:._-]*$/;

/** Whether a key keeps the contract: 1–200 characters of `A–Z a–z 0–9 : . _ -`. */
export function isStorageKey(key: string): boolean {
	return key.length > 0 && key.length <= MAX_STORAGE_KEY_LENGTH && KEY_CHARACTERS.test(key);
}

/**
 * Refuses a key that doesn't keep the contract.
 *
 * @throws {TypeError}
 */
export function assertStorageKey(key: string): void {
	if (typeof key !== 'string' || !isStorageKey(key)) {
		throw new TypeError(
			`A storage key is 1–${String(MAX_STORAGE_KEY_LENGTH)} characters of A–Z, a–z, 0–9, ":", ".", "_" and "-": ${JSON.stringify(key)}`,
		);
	}
}

/**
 * Refuses a prefix that no key could start with. An empty prefix is allowed: it lists every key.
 *
 * @throws {TypeError}
 */
export function assertStoragePrefix(prefix: string): void {
	if (prefix !== '') {
		assertStorageKey(prefix);
	}
}
