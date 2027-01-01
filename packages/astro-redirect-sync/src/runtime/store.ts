/**
 * The rules a server instance matches requests against: compiled once, kept in memory, and kept
 * current from the store and, if asked, from WordPress.
 *
 * In the store, the sync route (A10) writes a version's payload under `redirect-sync:rules:<version>`
 * first, then points `redirect-sync:version` at it. A reader can see the new version key before
 * the payload has reached it (Workers KV takes up to 60 seconds), so a version whose payload isn't
 * there yet is left for the next check.
 */
import type { Payload, Storage } from '@wpdoctor/astro-redirect-sync-core';
import { compileRules, type RuleIndex } from '../matcher/index.js';
import { RULES_SCHEMA, rulesPayload, type FetchedRules, type RulesPayload } from '../wordpress.js';
import type { Background } from './background.js';

/** The key that names the version in use. */
export const VERSION_KEY = 'redirect-sync:version';

/** What every version's payload key starts with. */
export const RULES_PREFIX = 'redirect-sync:rules:';

/** The key a version's payload is kept under. */
export function rulesKey(version: string): string {
	return `${RULES_PREFIX}${version}`;
}

/** How often a server instance checks the store for a new version, by default: 30 seconds. */
export const DEFAULT_CHECK_INTERVAL = 30;

/** How long an instance with no rules waits before it tries again: 10 seconds. */
export const NO_RULES_RETRY = 10;

/** How long one storage operation, or making the store, may take: 5 seconds. */
export const STORAGE_TIMEOUT = 5;

export interface RedirectStoreOptions {
	/** Makes the store. Called again after it fails, but never while a call is still running. */
	storage: () => Promise<Storage>;
	/** Fetches the rules from WordPress; given a version, it may answer that it's still current. */
	fetchRules: (version?: string) => Promise<FetchedRules>;
	/** Seconds between checks of the store's version key. Default: 30. */
	checkInterval?: number | undefined;
	/** Seconds between checks with WordPress itself, for stores no notify reaches. Default: none. */
	pollInterval?: number | undefined;
	/** Told what went wrong, when the rules in use are kept. Default: `console.warn`. */
	warn?: ((message: string) => void) | undefined;
	/** The time in milliseconds. For tests. */
	now?: (() => number) | undefined;
}

export interface RedirectStore {
	/**
	 * The rules to match against, or null while there are none. With rules, it answers at once and
	 * starts any check that is due as background work. Without, the first caller loads them, from
	 * the store or else WordPress, and every caller meanwhile waits for that one load.
	 */
	index(background: Background): Promise<RuleIndex | null>;
	/** The version in use, or null. */
	readonly version: string | null;
	/** Uses a payload the caller has just fetched and written, such as the sync route's. */
	use(payload: RulesPayload): RuleIndex;
}

interface Current {
	payload: RulesPayload;
	index: RuleIndex;
}

export function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Rejects when `work` takes longer than `seconds`. */
export function within<T>(work: Promise<T>, seconds: number, what: string): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<never>((_resolve, reject) => {
		timer = setTimeout(() => {
			reject(new Error(`${what} took longer than ${String(seconds)} seconds`));
		}, seconds * 1000);
	});
	return Promise.race([work, timeout]).finally(() => {
		clearTimeout(timer);
	});
}

export function createRedirectStore(options: RedirectStoreOptions): RedirectStore {
	const checkInterval = (options.checkInterval ?? DEFAULT_CHECK_INTERVAL) * 1000;
	const pollInterval = options.pollInterval === undefined ? undefined : options.pollInterval * 1000;
	const warn =
		options.warn ??
		((text: string) => {
			console.warn(`[redirect-sync] ${text}`);
		});
	const now = options.now ?? (() => Date.now());

	let current: Current | undefined;
	let loading: Promise<RuleIndex | null> | undefined;
	let refreshing = false;
	let retryAt = 0;
	let nextCheck = 0;
	let nextPoll = 0;
	let made: Promise<Storage> | undefined;

	/** The store, made once; made again only after an attempt failed. */
	function storage(): Promise<Storage> {
		made ??= options.storage().catch((error: unknown) => {
			made = undefined;
			throw error;
		});
		return within(made, STORAGE_TIMEOUT, 'Making the store');
	}

	function use(payload: RulesPayload): RuleIndex {
		const index = compileRules(payload.rules);
		current = { payload, index };
		return index;
	}

	/** Whether a payload is no older than the one in use, by when WordPress built it. */
	function isCurrentOrNewer(payload: RulesPayload): boolean {
		return current === undefined || payload.generatedAt >= current.payload.generatedAt;
	}

	/** A version's payload from the store, checked as WordPress's answer is; null if not there yet. */
	async function readRules(store: Storage, version: string): Promise<RulesPayload | null> {
		const text = await within(store.get(rulesKey(version)), STORAGE_TIMEOUT, `Reading ${rulesKey(version)}`);
		if (text === null) {
			return null;
		}
		try {
			const data: unknown = JSON.parse(text);
			if (!isObject(data) || data.schema !== RULES_SCHEMA) {
				throw new Error(`it isn't a payload of schema ${String(RULES_SCHEMA)}`);
			}
			const payload = await rulesPayload(data as Payload);
			if (payload.version !== version) {
				throw new Error(`it holds version ${payload.version}`);
			}
			return payload;
		} catch (error) {
			warn(`The store's rules for version ${version} are damaged, so they aren't used: ${message(error)}`);
			return null;
		}
	}

	/** Writes the payload, then points the version key at it unless a version appeared meanwhile. */
	async function seed(store: Storage, payload: RulesPayload): Promise<void> {
		try {
			await within(store.set(rulesKey(payload.version), JSON.stringify(payload)), STORAGE_TIMEOUT, 'Saving the rules');
			if ((await within(store.get(VERSION_KEY), STORAGE_TIMEOUT, 'Reading the version')) === null) {
				await within(store.set(VERSION_KEY, payload.version), STORAGE_TIMEOUT, 'Saving the version');
			}
		} catch (error) {
			warn(`The rules from WordPress couldn't be saved to the store (${store.name}): ${message(error)}`);
		}
	}

	/** With no rules: from the store, or else from WordPress, saving them if the store is empty. */
	async function load(background: Background): Promise<RuleIndex | null> {
		let empty: Storage | undefined;
		try {
			const store = await storage();
			const version = await within(store.get(VERSION_KEY), STORAGE_TIMEOUT, 'Reading the version');
			if (version === null) {
				empty = store;
			} else {
				const payload = await readRules(store, version);
				if (payload !== null) {
					return use(payload);
				}
			}
		} catch (error) {
			warn(`The store couldn't be read, so the rules come from WordPress: ${message(error)}`);
		}
		try {
			const fetched = await options.fetchRules();
			if (!fetched.modified) {
				throw new Error('WordPress answered that rules it was never asked about are current');
			}
			const index = use(fetched.payload);
			if (empty !== undefined) {
				background(seed(empty, fetched.payload));
			}
			return index;
		} catch (error) {
			retryAt = now() + NO_RULES_RETRY * 1000;
			warn(
				`There are no redirect rules yet, and WordPress couldn't give them, so redirects are off for ${String(NO_RULES_RETRY)} seconds: ${message(error)}`,
			);
			return null;
		}
	}

	/** A new version from the store, if there is one and its payload has arrived. */
	async function checkStore(): Promise<void> {
		try {
			const store = await storage();
			const version = await within(store.get(VERSION_KEY), STORAGE_TIMEOUT, 'Reading the version');
			if (version === null || version === current?.payload.version) {
				return;
			}
			const payload = await readRules(store, version);
			if (payload !== null && isCurrentOrNewer(payload)) {
				use(payload);
			}
		} catch (error) {
			warn(`The store couldn't be checked for new rules, so the rules in use are kept: ${message(error)}`);
		}
	}

	/** New rules from WordPress, if they changed. */
	async function poll(): Promise<void> {
		try {
			const fetched = await options.fetchRules(current?.payload.version);
			if (fetched.modified && isCurrentOrNewer(fetched.payload)) {
				use(fetched.payload);
			}
		} catch (error) {
			warn(`WordPress couldn't be asked for new rules, so the rules in use are kept: ${message(error)}`);
		}
	}

	/** The checks that are due, one run at a time. */
	async function refresh(storeDue: boolean, pollDue: boolean): Promise<void> {
		refreshing = true;
		try {
			if (storeDue) {
				await checkStore();
				nextCheck = now() + checkInterval;
			}
			if (pollDue && pollInterval !== undefined) {
				await poll();
				nextPoll = now() + pollInterval;
			}
		} finally {
			refreshing = false;
		}
	}

	return {
		get version() {
			return current?.payload.version ?? null;
		},

		use(payload) {
			const index = use(payload);
			nextCheck = now() + checkInterval;
			return index;
		},

		index(background) {
			const time = now();
			if (current !== undefined) {
				const storeDue = time >= nextCheck;
				const pollDue = pollInterval !== undefined && time >= nextPoll;
				if (!refreshing && (storeDue || pollDue)) {
					background(refresh(storeDue, pollDue));
				}
				return Promise.resolve(current.index);
			}
			if (loading !== undefined) {
				return loading;
			}
			if (time < retryAt) {
				return Promise.resolve(null);
			}
			loading = load(background).finally(() => {
				loading = undefined;
				const loaded = now();
				nextCheck = loaded + checkInterval;
				nextPoll = loaded + (pollInterval ?? 0);
			});
			return loading;
		},
	};
}
