import {
	SIGNATURE_HEADER,
	TIMESTAMP_HEADER,
	WordPressError,
	memory,
	sign,
	type Storage,
} from '@wpdoctor/astro-redirect-sync-core';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import notify from '../../../contract/notify.json' with { type: 'json' };
import example from '../../../contract/payload.json' with { type: 'json' };
import { matchRule, type RedirectRule } from '../src/matcher/index.js';
import type { Background } from '../src/runtime/background.js';
import {
	STORAGE_TIMEOUT,
	VERSION_KEY,
	createRedirectStore,
	rulesKey,
	type RedirectStore,
} from '../src/runtime/store.js';
import { DEFAULT_SYNC_PATH, createSyncHandler, type SyncOptions, type SyncReport } from '../src/runtime/sync.js';
import { rulesVersion, type FetchedRules, type RulesPayload } from '../src/wordpress.js';

const SECRET = notify.secret;
const NOW = notify.now * 1000;
const payload = example.payload as RulesPayload;

function contractAnswer(name: string): { status: number; body: unknown } {
	const found = notify.answers.find((candidate) => candidate.name === name);
	if (found === undefined) {
		throw new Error(`notify.json has no answer named ${name}`);
	}
	return { status: found.status, body: found.body };
}

/** The body of the contract's report of that name. */
function contractReport(name: string): unknown {
	const found = notify.report.requests.find((candidate) => candidate.name === name);
	if (found === undefined) {
		throw new Error(`notify.json has no report named ${name}`);
	}
	return JSON.parse(found.body);
}

type ContractNotify = (typeof notify.requests)[number];

function contractNotify(frontend: string): ContractNotify {
	const found = notify.requests.find((candidate) => candidate.frontend === frontend);
	if (found === undefined) {
		throw new Error(`notify.json has no request for ${frontend}`);
	}
	return found;
}

/** The contract's notify to a frontend at the root of its host. */
const rootNotify = contractNotify('https://www.example.com');
/** The contract's notify to a frontend at https://example.com/shop. */
const shopNotify = contractNotify('https://example.com/shop');
/** The body of the contract's notifies. */
const NOTIFY_BODY = rootNotify.body;

function contractRequest(sent: ContractNotify, url = sent.url): Request {
	return new Request(url, { method: sent.method, headers: sent.headers, body: sent.body });
}

/** A notify signed now, for the path of `url`, with the method and body given. */
async function signedRequest(
	url: string,
	{
		method = 'POST',
		signedMethod = method,
		body = NOTIFY_BODY,
	}: { method?: string; signedMethod?: string; body?: string } = {},
): Promise<Request> {
	const path = new URL(url).pathname;
	const headers = await sign(SECRET, { method: signedMethod, path, body }, notify.now);
	return new Request(url, {
		method,
		headers: { 'content-type': 'application/json', ...headers },
		...(method === 'GET' ? {} : { body }),
	});
}

function rule(id: number, source: string, target: string, regex = false): RedirectRule {
	return {
		id,
		source,
		key: regex ? 'regex' : source,
		target,
		status: 301,
		regex,
		ignoreCase: false,
		ignoreTrailing: false,
		query: 'ignore',
	};
}

async function payloadOf(rules: RedirectRule[], generatedAt = '2027-01-01T00:05:00Z'): Promise<RulesPayload> {
	return {
		schema: 1,
		version: await rulesVersion(rules),
		generatedAt,
		rules,
		skipped: { total: 0, byReason: { condition: 0, action: 0, code: 0, 'empty-target': 0 } },
	};
}

/** A store in memory that records its writes and deletes, and can be made to fail or hang. */
function fakeStorage() {
	const inner = memory();
	const state = {
		writes: [] as string[],
		deletes: [] as string[],
		failing: new Set<'get' | 'set' | 'delete' | 'list'>(),
		hanging: false,
	};
	const gate = <T>(operation: 'get' | 'set' | 'delete' | 'list', work: () => Promise<T>): Promise<T> => {
		if (state.hanging) {
			return new Promise(() => undefined);
		}
		return state.failing.has(operation) ? Promise.reject(new Error('connection refused')) : work();
	};
	const storage: Storage = {
		name: 'fake',
		get: (key) => gate('get', () => inner.get(key)),
		set: (key, value) => {
			state.writes.push(key);
			return gate('set', () => inner.set(key, value));
		},
		delete: (key) => {
			state.deletes.push(key);
			return gate('delete', () => inner.delete(key));
		},
		list: (prefix) => gate('list', () => inner.list(prefix)),
	};
	return { storage, inner, state };
}

let pending: Promise<unknown>[];
let warnings: string[];
const background: Background = (work) => {
	pending.push(work);
};

beforeEach(() => {
	pending = [];
	warnings = [];
});

afterEach(() => {
	vi.useRealTimers();
});

/** Waits for all the background work, including work that background work started. */
async function settled(): Promise<void> {
	let seen = -1;
	while (seen !== pending.length) {
		seen = pending.length;
		await Promise.all(pending);
	}
}

interface Handled {
	status: number;
	body: unknown;
	response: Response;
	/** The report the sync sent after this answer, if it sent one. */
	report: SyncReport | undefined;
}

interface Setup {
	storage: ReturnType<typeof fakeStorage>;
	store: RedirectStore;
	fetches: number;
	reports: SyncReport[];
	handle: (request: Request) => Promise<Handled>;
}

function setup(overrides: Partial<SyncOptions> & { fetched?: () => Promise<FetchedRules> } = {}): Setup {
	const storage = fakeStorage();
	const { fetched = () => Promise.resolve({ modified: true, payload }), ...rest } = overrides;
	const result: Setup = {
		storage,
		fetches: 0,
		reports: [],
		store: createRedirectStore({
			storage: () => Promise.resolve(storage.storage),
			fetchRules: () => Promise.reject(new Error('the store under test never fetches')),
			warn: (text) => warnings.push(text),
		}),
		handle: async (request) => {
			const before = result.reports.length;
			const response = await handler(request, background);
			await settled();
			return {
				status: response.status,
				body: await response.clone().json(),
				response,
				report: result.reports[before],
			};
		},
	};
	const handler = createSyncHandler({
		secret: () => SECRET,
		storage: () => Promise.resolve(storage.storage),
		fetchRules: () => {
			result.fetches += 1;
			return fetched();
		},
		report: (report) => {
			result.reports.push(report);
			return Promise.resolve();
		},
		store: result.store,
		warn: (text) => warnings.push(text),
		now: () => NOW,
		// The contract's reports are for a frontend with trailingSlash: 'always'.
		trailingSlash: 'always',
		...rest,
	});
	return result;
}

describe('a notify as the contract signs it', () => {
	test.each(notify.requests.map((request) => [request.name, request] as const))(
		'%s: verified and accepted, then pulled, stored and reported as "synced"',
		async (_name, sent) => {
			const { handle, storage, store } = setup();
			const { status, body, report } = await handle(contractRequest(sent));
			expect({ status, body }).toEqual(contractAnswer('accepted'));
			expect(report).toEqual(contractReport('synced'));
			expect(await storage.inner.get(VERSION_KEY)).toBe(payload.version);
			expect(JSON.parse((await storage.inner.get(rulesKey(payload.version))) ?? 'null')).toEqual(payload);
			expect(store.version).toBe(payload.version);
		},
	);

	test('the same rules again: reported as "unchanged", and nothing is written', async () => {
		const { handle, storage } = setup();
		await handle(contractRequest(rootNotify));
		storage.state.writes = [];
		const { status, report } = await handle(contractRequest(rootNotify));
		expect(status).toBe(202);
		expect(report).toEqual(contractReport('unchanged'));
		expect(storage.state.writes).toEqual([]);
	});

	test('the answer does not wait for the sync', async () => {
		const storage = fakeStorage();
		const handler = createSyncHandler({
			secret: () => SECRET,
			storage: () => Promise.resolve(storage.storage),
			fetchRules: () => new Promise(() => undefined),
			report: () => Promise.resolve(),
			store: createRedirectStore({
				storage: () => Promise.resolve(storage.storage),
				fetchRules: () => Promise.reject(new Error()),
			}),
			now: () => NOW,
		});
		const response = await handler(contractRequest(rootNotify), background);
		expect(response.status).toBe(202);
		expect(pending).toHaveLength(1);
	});

	test("the report carries the notify's own ID", async () => {
		const { handle } = setup();
		const body = JSON.stringify({ event: 'redirects.changed', id: 'c'.repeat(32) });
		const { status, body: answered, report } = await handle(await signedRequest(rootNotify.url, { body }));
		expect(status).toBe(202);
		expect(answered).toEqual({ id: 'c'.repeat(32) });
		expect(report).toMatchObject({ id: 'c'.repeat(32), version: payload.version });
	});

	test('the default path is the contract’s', () => {
		expect(DEFAULT_SYNC_PATH).toBe(notify.syncPath.default);
	});

	test('answers are JSON and never cached', async () => {
		const { handle } = setup();
		const { response } = await handle(contractRequest(rootNotify));
		expect(response.headers.get('content-type')).toBe('application/json');
		expect(response.headers.get('cache-control')).toBe('no-store');
	});
});

describe('the signature', () => {
	test.each([
		['expired', NOW + 301_000],
		['future', NOW - 301_000],
	])('%s: 401, as the contract answers', async (name, now) => {
		const { handle, storage } = setup({ now: () => now });
		const { status, body } = await handle(contractRequest(rootNotify));
		expect({ status, body }).toEqual(contractAnswer(name));
		expect(storage.state.writes).toEqual([]);
	});

	test('300 seconds either way is still in the window', async () => {
		for (const now of [NOW + 300_000, NOW - 300_000]) {
			const { handle } = setup({ now: () => now });
			expect((await handle(contractRequest(rootNotify))).status).toBe(202);
		}
	});

	test('bad-signature: another secret, 401 as the contract answers', async () => {
		const { handle } = setup({ secret: () => 'another-secret-that-is-long-enough-0123' });
		const { status, body } = await handle(contractRequest(rootNotify));
		expect({ status, body }).toEqual(contractAnswer('bad-signature'));
	});

	test('malformed: no signature headers, 401 as the contract answers', async () => {
		const { handle } = setup();
		const { status, body } = await handle(new Request(rootNotify.url, { method: 'POST', body: NOTIFY_BODY }));
		expect({ status, body }).toEqual(contractAnswer('malformed'));
	});

	test('a notify sent again within the window is answered again, and changes nothing', async () => {
		const { handle, storage } = setup();
		expect((await handle(contractRequest(rootNotify))).status).toBe(202);
		storage.state.writes = [];
		const again = await handle(contractRequest(rootNotify));
		expect(again.status).toBe(202);
		expect(again.report).toMatchObject({ changed: false });
		expect(storage.state.writes).toEqual([]);
	});

	test('a notify replayed after the window: expired', async () => {
		let now = NOW;
		const { handle } = setup({ now: () => now });
		expect((await handle(contractRequest(rootNotify))).status).toBe(202);
		now = NOW + 10 * 60_000;
		expect((await handle(contractRequest(rootNotify))).body).toMatchObject({ signature: 'expired' });
	});

	test('a notify replayed to another site’s path: bad-signature', async () => {
		const { handle } = setup();
		// Signed for https://example.com/shop/_wpdoctor/redirect-sync, sent to a site at the root.
		const replayed = contractRequest(shopNotify, `https://example.com${DEFAULT_SYNC_PATH}`);
		expect((await handle(replayed)).body).toMatchObject({ signature: 'bad-signature' });
	});

	test('a notify replayed to another sync path: bad-signature', async () => {
		const { handle } = setup();
		const replayed = contractRequest(rootNotify, 'https://www.example.com/hooks/redirect-sync');
		expect((await handle(replayed)).body).toMatchObject({ signature: 'bad-signature' });
	});

	test('a request signed for another method: bad-signature', async () => {
		const { handle } = setup();
		// Such as this site's own signed GET of the rules, replayed as a notify.
		const request = await signedRequest(rootNotify.url, { signedMethod: 'GET', body: '' });
		expect((await handle(request)).body).toMatchObject({ signature: 'bad-signature' });
	});

	test('a body changed after signing: bad-signature', async () => {
		const { handle } = setup();
		const changed = new Request(rootNotify.url, {
			method: 'POST',
			headers: rootNotify.headers,
			body: '{"event":"redirects.changed","x":1}',
		});
		expect((await handle(changed)).body).toMatchObject({ signature: 'bad-signature' });
	});

	test('the query string is signed too', async () => {
		const { handle } = setup();
		const url = `${rootNotify.url}?a=1`;
		const headers = await sign(
			SECRET,
			{ method: 'POST', path: `${DEFAULT_SYNC_PATH}?a=1`, body: NOTIFY_BODY },
			notify.now,
		);
		const signed = new Request(url, { method: 'POST', headers: { ...headers }, body: NOTIFY_BODY });
		expect((await handle(signed)).status).toBe(202);
		const unsigned = new Request(url, { method: 'POST', headers: rootNotify.headers, body: NOTIFY_BODY });
		expect((await handle(unsigned)).body).toMatchObject({ signature: 'bad-signature' });
	});

	test('the body is checked as bytes: a body that isn’t UTF-8 still verifies, and is no notify', async () => {
		const { handle, fetches } = setup();
		const body = new Uint8Array([0xff, 0xfe, 0x00, 0x7b]);
		const headers = await sign(SECRET, { method: 'POST', path: DEFAULT_SYNC_PATH, body }, notify.now);
		const request = new Request(rootNotify.url, { method: 'POST', headers: { ...headers }, body });
		expect(await handle(request)).toMatchObject(contractAnswer('request'));
		expect(fetches).toBe(0);
	});
});

describe('the body', () => {
	test.each([
		['no ID', '{"event":"redirects.changed"}'],
		['an ID in uppercase', `{"event":"redirects.changed","id":"${'A'.repeat(32)}"}`],
		['an ID too short', `{"event":"redirects.changed","id":"${'a'.repeat(31)}"}`],
		['an ID that is a number', '{"event":"redirects.changed","id":7}'],
		['another event', `{"event":"rules.changed","id":"${'a'.repeat(32)}"}`],
		['another field', `{"event":"redirects.changed","id":"${'a'.repeat(32)}","x":1}`],
		['a list', '[]'],
		['not JSON', 'redirects.changed'],
		['empty', ''],
	])('%s, signed right: 400, as the contract answers, and no sync', async (_name, body) => {
		const setUp = setup();
		const handled = await setUp.handle(await signedRequest(rootNotify.url, { body }));
		expect({ status: handled.status, body: handled.body }).toEqual(contractAnswer('request'));
		expect(setUp.fetches).toBe(0);
		expect(setUp.reports).toEqual([]);
	});
});

describe('the method', () => {
	test.each(['GET', 'PUT', 'DELETE'])('%s: 405, with Allow: POST, even when signed', async (method) => {
		const { handle } = setup();
		const { status, body, response } = await handle(await signedRequest(rootNotify.url, { method }));
		expect(status).toBe(405);
		expect(body).toEqual({ error: 'method', message: 'The sync route takes POST only.' });
		expect(response.headers.get('allow')).toBe('POST');
	});
});

describe('the secret', () => {
	test.each([
		['not set', undefined],
		['empty', ''],
	])('%s: 503, as the contract answers', async (_name, secret) => {
		const { handle, fetches } = setup({ secret: () => secret });
		const { status, body } = await handle(contractRequest(rootNotify));
		expect({ status, body }).toEqual(contractAnswer('no-secret'));
		expect(fetches).toBe(0);
	});

	test('shorter than 32 bytes: 503, and the message says why', async () => {
		const { handle } = setup({ secret: () => 'x'.repeat(31) });
		const { status, body } = await handle(contractRequest(rootNotify));
		expect(status).toBe(503);
		expect(body).toEqual({
			error: 'no-secret',
			message:
				"This site's WPDOCTOR_SECRET is shorter than 32 bytes, so it isn't used: give it the secret WordPress has.",
		});
	});

	test('is read on each request', async () => {
		const env: { secret?: string } = {};
		const { handle } = setup({ secret: () => env.secret });
		expect((await handle(contractRequest(rootNotify))).status).toBe(503);
		env.secret = SECRET;
		expect((await handle(contractRequest(rootNotify))).status).toBe(202);
	});
});

describe('WordPress', () => {
	test('fails: reported as wordpress with its message, logged, and nothing is written or used', async () => {
		const failure = new WordPressError(
			'http',
			'WordPress answered 503 (wpdoctor_rules_unavailable) to the rules request.',
			{ status: 503 },
		);
		const { handle, storage, store } = setup({ fetched: () => Promise.reject(failure) });
		const { status, report } = await handle(contractRequest(rootNotify));
		expect(status).toBe(202);
		const message =
			"The rules couldn't be pulled from WordPress: WordPress answered 503 (wpdoctor_rules_unavailable) to the rules request.";
		expect(report).toEqual({ id: notify.id, error: 'wordpress', message });
		expect(warnings).toEqual([message]);
		expect(storage.state.writes).toEqual([]);
		expect(store.version).toBeNull();
	});

	test('answers 304 to a request in full: reported as wordpress', async () => {
		const { handle, storage } = setup({ fetched: () => Promise.resolve({ modified: false }) });
		const { status, report } = await handle(contractRequest(rootNotify));
		expect(status).toBe(202);
		expect(report).toMatchObject({ id: notify.id, error: 'wordpress' });
		expect(storage.state.writes).toEqual([]);
	});

	test('no usable address: 502, as the contract answers, with nothing pulled or reported', async () => {
		const message = (contractAnswer('wordpress').body as { message: string }).message;
		const setUp = setup({ wordpressProblem: () => message });
		const handled = await setUp.handle(contractRequest(rootNotify));
		expect({ status: handled.status, body: handled.body }).toEqual(contractAnswer('wordpress'));
		expect(setUp.fetches).toBe(0);
		expect(setUp.reports).toEqual([]);
	});

	test('the address is checked only after the signature and the body', async () => {
		let asked = 0;
		const setUp = setup({
			wordpressProblem: () => {
				asked += 1;
				return null;
			},
		});
		await setUp.handle(new Request(rootNotify.url, { method: 'POST', body: NOTIFY_BODY }));
		await setUp.handle(await signedRequest(rootNotify.url, { body: '{}' }));
		expect(asked).toBe(0);
		await setUp.handle(contractRequest(rootNotify));
		expect(asked).toBe(1);
	});

	test('is asked only after the signature passes', async () => {
		const setUp = setup();
		await setUp.handle(new Request(rootNotify.url, { method: 'POST', body: NOTIFY_BODY }));
		expect(setUp.fetches).toBe(0);
	});
});

describe('the report', () => {
	test('that WordPress refuses as stale is dropped quietly', async () => {
		const { handle } = setup({
			report: () =>
				Promise.reject(
					new WordPressError('http', 'WordPress answered 409 wpdoctor_report_stale.', {
						status: 409,
						code: 'wpdoctor_report_stale',
					}),
				),
		});
		expect((await handle(contractRequest(rootNotify))).status).toBe(202);
		expect(warnings).toEqual([expect.stringMatching(/^1 Redirection rule never fires/)]);
	});

	test('that fails otherwise is logged', async () => {
		const { handle, store } = setup({
			trailingSlash: 'ignore',
			report: () => Promise.reject(new WordPressError('timeout', "WordPress didn't answer within 6 s. (tried twice)")),
		});
		expect((await handle(contractRequest(rootNotify))).status).toBe(202);
		expect(warnings).toEqual([
			"The result of the sync couldn't be reported to WordPress, which notifies this site again when no report comes: WordPress didn't answer within 6 s. (tried twice)",
		]);
		expect(store.version).toBe(payload.version);
	});

	test('a failed sync is reported and logged even when the report fails too', async () => {
		const { handle } = setup({
			fetched: () => Promise.reject(new Error('refused')),
			report: () => Promise.reject(new Error('refused again')),
		});
		await handle(contractRequest(rootNotify));
		expect(warnings).toEqual([
			"The rules couldn't be pulled from WordPress: refused",
			"The result of the sync couldn't be reported to WordPress, which notifies this site again when no report comes: refused again",
		]);
	});
});

describe('storage', () => {
	test('can’t be made: reported as storage, before WordPress is asked', async () => {
		const setUp = setup({ storage: () => Promise.reject(new Error('REDIS_URL is not set')) });
		const { status, report } = await setUp.handle(contractRequest(rootNotify));
		expect(status).toBe(202);
		expect(report).toEqual({
			id: notify.id,
			error: 'storage',
			message: "The store couldn't be read: REDIS_URL is not set",
		});
		expect(setUp.fetches).toBe(0);
	});

	test('can’t be read: reported as storage', async () => {
		const setUp = setup();
		setUp.storage.state.failing.add('get');
		const { report } = await setUp.handle(contractRequest(rootNotify));
		expect(report).toEqual({
			id: notify.id,
			error: 'storage',
			message: "The store couldn't be read: connection refused",
		});
		expect(setUp.fetches).toBe(0);
	});

	test('can’t be written: reported as storage, and the rules aren’t used', async () => {
		const { handle, storage, store } = setup();
		storage.state.failing.add('set');
		const { report } = await handle(contractRequest(rootNotify));
		expect(report).toEqual({
			id: notify.id,
			error: 'storage',
			message: 'The rules could not be written to storage (fake): connection refused',
		});
		expect(store.version).toBeNull();
	});

	test('hangs: reported as storage after 5 seconds', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		const { handle, storage } = setup();
		storage.state.hanging = true;
		const seen = { reading: false };
		const get = storage.storage.get.bind(storage.storage);
		storage.storage.get = (key) => {
			seen.reading = true;
			return get(key);
		};
		const answered = handle(contractRequest(rootNotify));
		// Web Crypto checks the signature off the timer loop, so wait for the read to begin.
		while (!seen.reading) {
			await new Promise((resolve) => setImmediate(resolve));
		}
		await vi.advanceTimersByTimeAsync(STORAGE_TIMEOUT * 1000);
		const { status, report } = await answered;
		expect(status).toBe(202);
		expect(report).toEqual({
			id: notify.id,
			error: 'storage',
			message: "The store couldn't be read: Reading the version took longer than 5 seconds",
		});
	});

	test('takes more than 5 seconds to make: reported as storage', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		const seen = { making: false };
		const { handle } = setup({
			storage: () => {
				seen.making = true;
				return new Promise(() => undefined);
			},
		});
		const answered = handle(contractRequest(rootNotify));
		while (!seen.making) {
			await new Promise((resolve) => setImmediate(resolve));
		}
		await vi.advanceTimersByTimeAsync(STORAGE_TIMEOUT * 1000);
		expect((await answered).report).toEqual({
			id: notify.id,
			error: 'storage',
			message: "The store couldn't be read: Making the store took longer than 5 seconds",
		});
	});

	test('the payload is written before the version key that points at it', async () => {
		const { handle, storage } = setup();
		await handle(contractRequest(rootNotify));
		expect(storage.state.writes).toEqual([rulesKey(payload.version), VERSION_KEY]);
	});

	test('changed compares with the store’s version key, not this instance’s memory', async () => {
		const older = await payloadOf([rule(1, '/a', '/b')], '2026-12-31T00:00:00Z');

		// This instance holds an older version, but the store already has WordPress's.
		const behind = setup();
		behind.store.use(older);
		await behind.storage.inner.set(rulesKey(payload.version), JSON.stringify(payload));
		await behind.storage.inner.set(VERSION_KEY, payload.version);
		expect((await behind.handle(contractRequest(rootNotify))).report).toMatchObject({ changed: false });
		expect(behind.store.version).toBe(payload.version);

		// This instance holds WordPress's version, but the store doesn't.
		const empty = setup();
		empty.store.use(payload);
		expect((await empty.handle(contractRequest(rootNotify))).report).toMatchObject({ changed: true });
		expect(await empty.storage.inner.get(VERSION_KEY)).toBe(payload.version);
	});
});

describe('the rules', () => {
	test('are used at once: this instance redirects with them', async () => {
		const rules = [rule(1, '/old', '/new')];
		const { handle, store } = setup({
			fetched: async () => ({ modified: true, payload: await payloadOf(rules) }),
		});
		await handle(contractRequest(rootNotify));
		const index = await store.index(background);
		expect(index === null ? null : matchRule(index, '/old')?.location).toBe('/new');
	});

	test('uncompilable IDs are ascending, each once', async () => {
		const possessive = '^/a.*+$';
		const rules = [
			rule(9, possessive, '/x', true),
			rule(3, possessive, '/x', true),
			rule(9, possessive, '/y', true),
			rule(5, '/fine', '/x'),
		];
		const { handle } = setup({ fetched: async () => ({ modified: true, payload: await payloadOf(rules) }) });
		const { report } = await handle(contractRequest(rootNotify));
		expect(report).toMatchObject({ count: 4, uncompilable: [3, 9] });
	});
});

describe('trailingSlash', () => {
	test('by default Astro’s own, ignore: no rule is unreachable, and nothing is logged', async () => {
		const { handle } = setup({ trailingSlash: undefined });
		const { report } = await handle(contractRequest(rootNotify));
		expect(report).toMatchObject({ trailingSlash: { setting: 'ignore', unreachable: [] } });
		expect(warnings).toEqual([]);
	});

	test('the rules it keeps from firing are reported and logged, with how to fix them', async () => {
		const { handle } = setup();
		const { report } = await handle(contractRequest(rootNotify));
		expect(report).toMatchObject({ trailingSlash: { setting: 'always', unreachable: [2] } });
		expect(warnings).toEqual([
			"1 Redirection rule never fires on this site: with trailingSlash: 'always', Astro redirects every path it matches to the same path with a trailing slash before the middleware runs, and it doesn't match that one. Rule: 2 (/Blog/Post). Switch on \"Ignore trailing slashes\" in each rule, or write its source with a trailing slash. For a regex rule, end the pattern with /?$.",
		]);
	});

	test('never: rules that end with a slash; the log names ten and counts the rest', async () => {
		const rules = [
			...Array.from({ length: 12 }, (_, i) => rule(i + 1, `/old-${String(i + 1)}/`, '/new')),
			rule(20, '/fine', '/new'),
			rule(21, '^/blog/([a-z-]+)/$', '/new', true),
		];
		const { handle } = setup({
			trailingSlash: 'never',
			fetched: async () => ({ modified: true, payload: await payloadOf(rules) }),
		});
		const { report } = await handle(contractRequest(rootNotify));
		expect(report).toMatchObject({
			trailingSlash: { setting: 'never', unreachable: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 21] },
		});
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toMatch(
			/^13 Redirection rules never fire on this site: with trailingSlash: 'never', Astro redirects every path they match to the same path without its trailing slash before the middleware runs, and they don't match that one\. Rules: 1 \(\/old-1\/\), 2 .* 10 \(\/old-10\/\) and 3 more\. Switch on "Ignore trailing slashes" in each rule, or write its source without a trailing slash\. For a regex rule, end the pattern with \/\?\$ rather than \/\$\.$/,
		);
	});
});

describe('old versions', () => {
	test('are deleted after the sync, keeping the one in use', async () => {
		const { handle, storage } = setup();
		const old = await payloadOf([rule(1, '/a', '/b')], '2026-12-30T00:00:00Z');
		await storage.inner.set(rulesKey(old.version), JSON.stringify(old));
		await storage.inner.set(VERSION_KEY, old.version);
		await storage.inner.set('redirect-sync:rules:leftover', '{}');
		await storage.inner.set('other:key', 'kept');

		await handle(contractRequest(rootNotify));
		expect((await storage.inner.list('')).sort()).toEqual([rulesKey(payload.version), 'other:key', VERSION_KEY].sort());
	});

	test('a version another sync pointed the key at meanwhile is kept', async () => {
		const newer = await payloadOf([rule(1, '/a', '/c')], '2027-01-01T00:10:00Z');
		const { storage, inner } = fakeStorage();
		// A later sync writes its version just after this one wrote its own.
		const racing: Storage = {
			...storage,
			set: async (key, value) => {
				await storage.set(key, value);
				if (key === VERSION_KEY && value === payload.version) {
					await inner.set(rulesKey(newer.version), JSON.stringify(newer));
					await inner.set(VERSION_KEY, newer.version);
				}
			},
		};
		const handler = createSyncHandler({
			secret: () => SECRET,
			storage: () => Promise.resolve(racing),
			fetchRules: () => Promise.resolve({ modified: true, payload }),
			report: () => Promise.resolve(),
			store: createRedirectStore({
				storage: () => Promise.resolve(racing),
				fetchRules: () => Promise.reject(new Error()),
			}),
			now: () => NOW,
		});
		expect((await handler(contractRequest(rootNotify), background)).status).toBe(202);
		await settled();
		expect((await inner.list('redirect-sync:rules:')).sort()).toEqual(
			[rulesKey(payload.version), rulesKey(newer.version)].sort(),
		);
	});

	test('a cleanup that fails is only a warning: the sync is still reported as synced', async () => {
		const { handle, storage } = setup({ trailingSlash: 'ignore' });
		storage.state.failing.add('list');
		const { report } = await handle(contractRequest(rootNotify));
		expect(report).toMatchObject({ changed: true });
		expect(warnings).toEqual([
			"Old versions of the rules couldn't be deleted from the store (fake): connection refused",
		]);
	});

	test('warnings go to console.warn by default', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
		const storage = fakeStorage();
		storage.state.failing.add('delete');
		await storage.inner.set('redirect-sync:rules:leftover', '{}');
		const handler = createSyncHandler({
			secret: () => SECRET,
			storage: () => Promise.resolve(storage.storage),
			fetchRules: () => Promise.resolve({ modified: true, payload }),
			report: () => Promise.resolve(),
			store: createRedirectStore({
				storage: () => Promise.resolve(storage.storage),
				fetchRules: () => Promise.reject(new Error()),
			}),
			now: () => NOW,
		});
		await handler(contractRequest(rootNotify), background);
		await settled();
		expect(warn).toHaveBeenCalledWith(
			"[redirect-sync] Old versions of the rules couldn't be deleted from the store (fake): connection refused",
		);
		warn.mockRestore();
	});
});

test('the time defaults to the clock', async () => {
	vi.useFakeTimers({ now: NOW + 1000, toFake: ['Date'] });
	const storage = fakeStorage();
	const handler = createSyncHandler({
		secret: () => SECRET,
		storage: () => Promise.resolve(storage.storage),
		fetchRules: () => Promise.resolve({ modified: true, payload }),
		report: () => Promise.resolve(),
		store: createRedirectStore({
			storage: () => Promise.resolve(storage.storage),
			fetchRules: () => Promise.reject(new Error()),
		}),
	});
	expect((await handler(contractRequest(rootNotify), background)).status).toBe(202);
	vi.setSystemTime(NOW + 301_000);
	expect((await handler(contractRequest(rootNotify), background)).status).toBe(401);
});

test('a signed header name is matched without regard to case', async () => {
	const { handle } = setup();
	const request = new Request(rootNotify.url, {
		method: 'POST',
		headers: {
			[TIMESTAMP_HEADER.toLowerCase()]: rootNotify.headers[TIMESTAMP_HEADER as keyof typeof rootNotify.headers],
			[SIGNATURE_HEADER.toUpperCase()]: rootNotify.headers[SIGNATURE_HEADER as keyof typeof rootNotify.headers],
		},
		body: NOTIFY_BODY,
	});
	expect((await handle(request)).status).toBe(202);
});
