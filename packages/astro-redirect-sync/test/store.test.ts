import { memory, type Storage } from '@wpdoctor/astro-redirect-sync-core';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { matchRule, type RedirectRule, type RuleIndex } from '../src/matcher/index.js';
import type { Background } from '../src/runtime/background.js';
import {
	DEFAULT_CHECK_INTERVAL,
	NO_RULES_RETRY,
	STORAGE_TIMEOUT,
	VERSION_KEY,
	createRedirectStore,
	rulesKey,
	type RedirectStoreOptions,
} from '../src/runtime/store.js';
import { rulesVersion, type FetchedRules, type RulesPayload } from '../src/wordpress.js';

function rule(id: number, source: string, target: string): RedirectRule {
	return {
		id,
		source,
		key: source.replace(/\/$/, ''),
		target,
		status: 301,
		regex: false,
		ignoreCase: true,
		ignoreTrailing: true,
		query: 'ignore',
	};
}

async function payload(target: string, generatedAt = '2026-12-31T12:00:00Z'): Promise<RulesPayload> {
	const rules = [rule(1, '/old/', target)];
	return {
		schema: 1,
		version: await rulesVersion(rules),
		generatedAt,
		rules,
		skipped: { total: 0, byReason: { condition: 0, action: 0, code: 0, 'empty-target': 0 } },
	};
}

/** Where `/old/` redirects to under these rules. */
function target(index: RuleIndex | null): string | null {
	return index === null ? null : (matchRule(index, '/old/')?.location ?? null);
}

/** Writes a version as the sync route does: its payload, then the version key. */
async function publish(storage: Storage, rules: RulesPayload): Promise<void> {
	await storage.set(rulesKey(rules.version), JSON.stringify(rules));
	await storage.set(VERSION_KEY, rules.version);
}

/** A store in memory that counts its reads and can be made to fail or hang. */
function fakeStorage() {
	const inner = memory();
	const state = { reads: 0, writes: [] as string[], failing: false, hanging: false };
	const gate = <T>(work: () => Promise<T>): Promise<T> => {
		if (state.hanging) {
			return new Promise(() => undefined);
		}
		return state.failing ? Promise.reject(new Error('connection refused')) : work();
	};
	const storage: Storage = {
		name: 'fake',
		get: (key) => {
			state.reads += 1;
			return gate(() => inner.get(key));
		},
		set: (key, value) => {
			state.writes.push(key);
			return gate(() => inner.set(key, value));
		},
		delete: (key) => gate(() => inner.delete(key)),
		list: (prefix) => gate(() => inner.list(prefix)),
	};
	return { storage, inner, state };
}

let time: number;
let pending: Promise<unknown>[];
let warnings: string[];
const background: Background = (work) => {
	pending.push(work);
};

/** Lets the background work started so far finish. */
async function settle(): Promise<void> {
	while (pending.length > 0) {
		await Promise.all(pending.splice(0));
	}
}

function seconds(count: number): void {
	time += count * 1000;
}

/** WordPress, answering from a list, and recording the versions it was asked about. */
function fakeWordPress(...answers: (FetchedRules | Error)[]) {
	const asked: (string | undefined)[] = [];
	const fetchRules = (version?: string): Promise<FetchedRules> => {
		asked.push(version);
		const answer = answers.length > 1 ? answers.shift() : answers[0];
		if (answer === undefined) {
			return Promise.reject(new Error('WordPress was asked more often than the test expects'));
		}
		return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
	};
	return { fetchRules, asked };
}

function store(options: Partial<RedirectStoreOptions> & Pick<RedirectStoreOptions, 'storage'>) {
	return createRedirectStore({
		fetchRules: () => Promise.reject(new Error('WordPress was not expected to be asked')),
		warn: (text) => warnings.push(text),
		now: () => time,
		...options,
	});
}

beforeEach(() => {
	time = Date.parse('2026-12-31T12:00:00Z');
	pending = [];
	warnings = [];
});

describe('with rules in the store', () => {
	test('loads the version in use and compiles it once', async () => {
		const { storage, state } = fakeStorage();
		const v1 = await payload('/one/');
		await publish(storage, v1);
		const redirects = store({ storage: () => Promise.resolve(storage) });
		const index = await redirects.index(background);
		expect(target(index)).toBe('/one/');
		expect(redirects.version).toBe(v1.version);
		state.reads = 0;
		expect(await redirects.index(background)).toBe(index);
		expect(state.reads).toBe(0);
		expect(warnings).toEqual([]);
	});

	test(`swaps to a new version at the next check, ${String(DEFAULT_CHECK_INTERVAL)} seconds on, in the background`, async () => {
		const { storage, state } = fakeStorage();
		await publish(storage, await payload('/one/'));
		const redirects = store({ storage: () => Promise.resolve(storage) });
		await redirects.index(background);
		await publish(storage, await payload('/two/', '2026-12-31T12:00:05Z'));
		state.reads = 0;

		seconds(DEFAULT_CHECK_INTERVAL - 0.001);
		expect(target(await redirects.index(background))).toBe('/one/');
		expect(pending).toEqual([]);

		seconds(0.001);
		expect(target(await redirects.index(background))).toBe('/one/');
		await settle();
		expect(target(await redirects.index(background))).toBe('/two/');
		expect(state.reads).toBe(2);
	});

	test('takes checkInterval in seconds', async () => {
		const { storage, state } = fakeStorage();
		await publish(storage, await payload('/one/'));
		const redirects = store({ storage: () => Promise.resolve(storage), checkInterval: 5 });
		await redirects.index(background);
		state.reads = 0;
		seconds(4);
		await redirects.index(background);
		expect(pending).toHaveLength(0);
		seconds(1);
		await redirects.index(background);
		await settle();
		expect(state.reads).toBe(1);
	});

	test("keeps the version in use while a new version's rules haven't arrived", async () => {
		const { storage, inner } = fakeStorage();
		await publish(storage, await payload('/one/'));
		const redirects = store({ storage: () => Promise.resolve(storage) });
		await redirects.index(background);
		const v2 = await payload('/two/', '2026-12-31T12:00:05Z');
		// Another location wrote both; here the version key has arrived, its rules not yet.
		await inner.set(VERSION_KEY, v2.version);

		seconds(DEFAULT_CHECK_INTERVAL);
		await redirects.index(background);
		await settle();
		expect(target(await redirects.index(background))).toBe('/one/');

		await inner.set(rulesKey(v2.version), JSON.stringify(v2));
		seconds(DEFAULT_CHECK_INTERVAL);
		await redirects.index(background);
		await settle();
		expect(target(await redirects.index(background))).toBe('/two/');
		expect(warnings).toEqual([]);
	});

	test('runs one check at a time', async () => {
		const { storage, state } = fakeStorage();
		await publish(storage, await payload('/one/'));
		const redirects = store({ storage: () => Promise.resolve(storage) });
		await redirects.index(background);
		state.hanging = true;
		state.reads = 0;
		seconds(DEFAULT_CHECK_INTERVAL);
		await redirects.index(background);
		seconds(DEFAULT_CHECK_INTERVAL);
		await redirects.index(background);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(pending).toHaveLength(1);
		expect(state.reads).toBe(1);
	});

	test('leaves an older version in the store alone', async () => {
		const { storage } = fakeStorage();
		const redirects = store({ storage: () => Promise.resolve(storage) });
		redirects.use(await payload('/new/', '2026-12-31T12:00:10Z'));
		// A store behind: a reader that saved what it fetched before the latest change.
		await publish(storage, await payload('/old-target/', '2026-12-31T12:00:00Z'));
		seconds(DEFAULT_CHECK_INTERVAL);
		await redirects.index(background);
		await settle();
		expect(target(await redirects.index(background))).toBe('/new/');
	});

	test.each([
		['text that is not JSON', () => Promise.resolve('{"schema":1,'), 'JSON'],
		['JSON that is not a payload', () => Promise.resolve('[1]'), "it isn't a payload of schema 1"],
		['a payload of another schema', async () => JSON.stringify({ ...(await payload('/two/')), schema: 2 }), 'schema 1'],
		[
			'a payload changed after it was written',
			async () => JSON.stringify({ ...(await payload('/two/')), rules: [rule(1, '/old/', '/evil/')] }),
			"version isn't the SHA-256 of the rules",
		],
		['the payload of another version', async () => JSON.stringify(await payload('/three/')), 'it holds version'],
	])("doesn't use %s from the store", async (_name, stored, said) => {
		const { storage, inner } = fakeStorage();
		await publish(storage, await payload('/one/'));
		const redirects = store({ storage: () => Promise.resolve(storage) });
		await redirects.index(background);
		const v2 = await payload('/two/', '2026-12-31T12:00:05Z');
		await inner.set(rulesKey(v2.version), await stored());
		await inner.set(VERSION_KEY, v2.version);
		seconds(DEFAULT_CHECK_INTERVAL);
		await redirects.index(background);
		await settle();
		expect(target(await redirects.index(background))).toBe('/one/');
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain(`The store's rules for version ${v2.version} are damaged, so they aren't used:`);
		expect(warnings[0]).toContain(said);
	});
});

describe('with an empty store', () => {
	test('fetches from WordPress once for every request waiting, then saves the rules', async () => {
		const { storage, inner } = fakeStorage();
		const v1 = await payload('/one/');
		const wordpress = fakeWordPress({ modified: true, payload: v1 });
		const redirects = store({ storage: () => Promise.resolve(storage), fetchRules: wordpress.fetchRules });
		const answers = await Promise.all([
			redirects.index(background),
			redirects.index(background),
			redirects.index(background),
		]);
		expect(answers.map(target)).toEqual(['/one/', '/one/', '/one/']);
		expect(new Set(answers).size).toBe(1);
		expect(wordpress.asked).toEqual([undefined]);
		await settle();
		expect(await inner.get(VERSION_KEY)).toBe(v1.version);
		expect(JSON.parse((await inner.get(rulesKey(v1.version))) ?? 'null')).toEqual(v1);
	});

	test("doesn't point the version key at what it saved when a version arrived meanwhile", async () => {
		const { storage, inner } = fakeStorage();
		const wordpress = fakeWordPress({ modified: true, payload: await payload('/one/') });
		const racing: Storage = {
			...storage,
			set: async (key, value) => {
				await storage.set(key, value);
				if (key.startsWith('redirect-sync:rules:')) {
					// The sync route, writing a newer version while this reader saves.
					await inner.set(VERSION_KEY, 'newer');
				}
			},
		};
		const redirects = store({ storage: () => Promise.resolve(racing), fetchRules: wordpress.fetchRules });
		await redirects.index(background);
		await settle();
		expect(await inner.get(VERSION_KEY)).toBe('newer');
	});

	test('reports rules it could not save, and keeps using them', async () => {
		const { storage, state } = fakeStorage();
		const wordpress = fakeWordPress({ modified: true, payload: await payload('/one/') });
		const failingWrites: Storage = { ...storage, set: () => Promise.reject(new Error('read-only replica')) };
		const redirects = store({ storage: () => Promise.resolve(failingWrites), fetchRules: wordpress.fetchRules });
		expect(target(await redirects.index(background))).toBe('/one/');
		await settle();
		expect(warnings).toEqual(["The rules from WordPress couldn't be saved to the store (fake): read-only replica"]);
		expect(state.writes).toEqual([]);
	});

	test('with the version key there before its rules, uses WordPress and writes nothing', async () => {
		const { storage, inner, state } = fakeStorage();
		const v2 = await payload('/two/');
		await inner.set(VERSION_KEY, v2.version);
		const wordpress = fakeWordPress({ modified: true, payload: v2 });
		const redirects = store({ storage: () => Promise.resolve(storage), fetchRules: wordpress.fetchRules });
		expect(target(await redirects.index(background))).toBe('/two/');
		await settle();
		expect(state.writes).toEqual([]);
		expect(warnings).toEqual([]);
	});

	test(`with WordPress down, has no rules, and waits ${String(NO_RULES_RETRY)} seconds before trying again`, async () => {
		const { storage } = fakeStorage();
		const wordpress = fakeWordPress(new Error('WordPress answered 503'), {
			modified: true,
			payload: await payload('/one/'),
		});
		const redirects = store({ storage: () => Promise.resolve(storage), fetchRules: wordpress.fetchRules });
		expect(await redirects.index(background)).toBeNull();
		expect(warnings).toEqual([
			"There are no redirect rules yet, and WordPress couldn't give them, so redirects are off for 10 seconds: WordPress answered 503",
		]);
		seconds(NO_RULES_RETRY - 0.001);
		expect(await redirects.index(background)).toBeNull();
		expect(wordpress.asked).toHaveLength(1);
		seconds(0.001);
		expect(target(await redirects.index(background))).toBe('/one/');
		expect(wordpress.asked).toHaveLength(2);
	});

	test("refuses WordPress's answer that rules it wasn't asked about are current", async () => {
		const { storage } = fakeStorage();
		const redirects = store({
			storage: () => Promise.resolve(storage),
			fetchRules: fakeWordPress({ modified: false }).fetchRules,
		});
		expect(await redirects.index(background)).toBeNull();
		expect(warnings[0]).toContain('WordPress answered that rules it was never asked about are current');
	});
});

describe('with the store down', () => {
	test('a cold instance takes the rules from WordPress, and saves nothing', async () => {
		const { storage, state } = fakeStorage();
		state.failing = true;
		const wordpress = fakeWordPress({ modified: true, payload: await payload('/one/') });
		const redirects = store({ storage: () => Promise.resolve(storage), fetchRules: wordpress.fetchRules });
		expect(target(await redirects.index(background))).toBe('/one/');
		await settle();
		expect(state.writes).toEqual([]);
		expect(warnings).toEqual(["The store couldn't be read, so the rules come from WordPress: connection refused"]);
	});

	test('an instance with rules keeps them', async () => {
		const { storage, state } = fakeStorage();
		await publish(storage, await payload('/one/'));
		const redirects = store({ storage: () => Promise.resolve(storage) });
		await redirects.index(background);
		state.failing = true;
		seconds(DEFAULT_CHECK_INTERVAL);
		await redirects.index(background);
		await settle();
		expect(target(await redirects.index(background))).toBe('/one/');
		expect(warnings).toEqual([
			"The store couldn't be checked for new rules, so the rules in use are kept: connection refused",
		]);
	});

	test('with WordPress down as well, has no rules', async () => {
		const { storage, state } = fakeStorage();
		state.failing = true;
		const redirects = store({
			storage: () => Promise.resolve(storage),
			fetchRules: fakeWordPress(new Error('timed out')).fetchRules,
		});
		expect(await redirects.index(background)).toBeNull();
		expect(warnings).toHaveLength(2);
	});

	test('a store that could not be made is made again at the next check', async () => {
		const { storage } = fakeStorage();
		await publish(storage, await payload('/two/', '2026-12-31T12:00:05Z'));
		const make = vi
			.fn<() => Promise<Storage>>()
			.mockRejectedValueOnce(new Error('REDIS_URL is not set'))
			.mockResolvedValue(storage);
		const wordpress = fakeWordPress({ modified: true, payload: await payload('/one/') });
		const redirects = store({ storage: make, fetchRules: wordpress.fetchRules });
		expect(target(await redirects.index(background))).toBe('/one/');
		expect(warnings).toEqual(["The store couldn't be read, so the rules come from WordPress: REDIS_URL is not set"]);
		seconds(DEFAULT_CHECK_INTERVAL);
		await redirects.index(background);
		await settle();
		expect(target(await redirects.index(background))).toBe('/two/');
		expect(make).toHaveBeenCalledTimes(2);
	});

	describe('taking too long', () => {
		beforeEach(() => {
			vi.useFakeTimers();
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		test(`a store still being made after ${String(STORAGE_TIMEOUT)} seconds counts as down, and isn't made twice`, async () => {
			const make = vi.fn(() => new Promise<Storage>(() => undefined));
			const wordpress = fakeWordPress({ modified: true, payload: await payload('/one/') });
			const redirects = store({ storage: make, fetchRules: wordpress.fetchRules });
			const loaded = redirects.index(background);
			await vi.advanceTimersByTimeAsync(STORAGE_TIMEOUT * 1000);
			expect(target(await loaded)).toBe('/one/');
			expect(warnings).toEqual([
				"The store couldn't be read, so the rules come from WordPress: Making the store took longer than 5 seconds",
			]);
			seconds(DEFAULT_CHECK_INTERVAL);
			await redirects.index(background);
			await vi.advanceTimersByTimeAsync(STORAGE_TIMEOUT * 1000);
			await settle();
			expect(make).toHaveBeenCalledTimes(1);
			expect(warnings).toHaveLength(2);
		});

		test('a read that never answers counts as the store down', async () => {
			const { storage, state } = fakeStorage();
			state.hanging = true;
			const wordpress = fakeWordPress({ modified: true, payload: await payload('/one/') });
			const redirects = store({ storage: () => Promise.resolve(storage), fetchRules: wordpress.fetchRules });
			const loaded = redirects.index(background);
			await vi.advanceTimersByTimeAsync(STORAGE_TIMEOUT * 1000);
			expect(target(await loaded)).toBe('/one/');
			expect(warnings).toEqual([
				"The store couldn't be read, so the rules come from WordPress: Reading the version took longer than 5 seconds",
			]);
		});
	});
});

describe('pollInterval', () => {
	test('asks WordPress, with the version in use, at most every pollInterval seconds', async () => {
		const { storage } = fakeStorage();
		const v1 = await payload('/one/');
		await publish(storage, v1);
		const v2 = await payload('/two/', '2026-12-31T12:01:00Z');
		const wordpress = fakeWordPress({ modified: false }, { modified: true, payload: v2 });
		const redirects = store({
			storage: () => Promise.resolve(storage),
			fetchRules: wordpress.fetchRules,
			checkInterval: 300,
			pollInterval: 60,
		});
		await redirects.index(background);
		seconds(59);
		await redirects.index(background);
		expect(wordpress.asked).toEqual([]);
		seconds(1);
		await redirects.index(background);
		await settle();
		expect(wordpress.asked).toEqual([v1.version]);
		expect(target(await redirects.index(background))).toBe('/one/');
		seconds(60);
		await redirects.index(background);
		await settle();
		expect(target(await redirects.index(background))).toBe('/two/');
		expect(wordpress.asked).toEqual([v1.version, v1.version]);
	});

	test("keeps the rules while WordPress can't be asked, and an older store doesn't undo a poll", async () => {
		const { storage } = fakeStorage();
		await publish(storage, await payload('/one/'));
		const wordpress = fakeWordPress(
			{ modified: true, payload: await payload('/two/', '2026-12-31T12:01:00Z') },
			new Error('WordPress answered 502'),
		);
		const redirects = store({
			storage: () => Promise.resolve(storage),
			fetchRules: wordpress.fetchRules,
			pollInterval: 30,
		});
		await redirects.index(background);
		seconds(30);
		await redirects.index(background);
		await settle();
		// The store still holds /one/, which a memory() store behind the poll would.
		expect(target(await redirects.index(background))).toBe('/two/');
		seconds(30);
		await redirects.index(background);
		await settle();
		expect(target(await redirects.index(background))).toBe('/two/');
		expect(warnings).toEqual([
			"WordPress couldn't be asked for new rules, so the rules in use are kept: WordPress answered 502",
		]);
	});

	test('is off unless set', async () => {
		const { storage } = fakeStorage();
		await publish(storage, await payload('/one/'));
		const redirects = store({ storage: () => Promise.resolve(storage) });
		await redirects.index(background);
		seconds(3600);
		await redirects.index(background);
		await settle();
		expect(warnings).toEqual([]);
	});
});

describe('use()', () => {
	test('takes rules the sync route wrote, and puts the next check off', async () => {
		const { storage, state } = fakeStorage();
		const redirects = store({ storage: () => Promise.resolve(storage) });
		const v1 = await payload('/one/');
		expect(target(redirects.use(v1))).toBe('/one/');
		expect(redirects.version).toBe(v1.version);
		seconds(DEFAULT_CHECK_INTERVAL - 1);
		expect(target(await redirects.index(background))).toBe('/one/');
		expect(state.reads).toBe(0);
	});

	test('has no version before any rules', () => {
		expect(store({ storage: () => Promise.resolve(memory()) }).version).toBeNull();
	});
});

test('warns on the console, marked as its own, by default', async () => {
	const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
	try {
		const redirects = createRedirectStore({
			storage: () => Promise.reject(new Error('no store')),
			fetchRules: () => Promise.reject(new Error('no WordPress')),
			now: () => time,
		});
		await redirects.index(background);
		expect(warn).toHaveBeenCalledWith(
			"[redirect-sync] The store couldn't be read, so the rules come from WordPress: no store",
		);
	} finally {
		warn.mockRestore();
	}
});
