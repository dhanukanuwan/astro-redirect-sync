import { WordPressError, wordpressClient } from '@wpdoctor/astro-redirect-sync-core';
import { describe, expect, test, vi } from 'vitest';
import example from '../../../contract/payload.json' with { type: 'json' };
import { RULES_ROUTE, SKIP_REASONS, fetchRules, rulesPayload, rulesVersion } from '../src/wordpress.js';

const SECRET = 'contract-test-secret-0123456789abcdef';
const PAYLOAD = example.payload;

/** A client whose fake `fetch` answers every request with `answer`, and records the requests. */
function clientAnswering(answer: () => Response) {
	const requests: { url: string; headers: Headers }[] = [];
	const fetch = vi.fn((input: string | URL | Request, init?: RequestInit) => {
		requests.push({
			url: input instanceof Request ? input.url : input.toString(),
			headers: new Headers(init?.headers),
		});
		return Promise.resolve(answer());
	});
	return { client: wordpressClient({ url: 'https://cms.example.com', auth: { secret: SECRET }, fetch }), requests };
}

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

/** The example payload, changed by `change`. */
function changed(change: (payload: Record<string, unknown>) => void): Record<string, unknown> {
	const copy = structuredClone(PAYLOAD) as unknown as Record<string, unknown>;
	change(copy);
	return copy;
}

/** The example payload with its first rule changed, and the version made to fit again. */
async function withRule(change: (rule: Record<string, unknown>) => void): Promise<Record<string, unknown>> {
	const payload = changed((copy) => {
		const [first] = copy.rules as Record<string, unknown>[];
		if (first !== undefined) {
			change(first);
		}
	});
	payload.version = await rulesVersion(payload.rules as unknown[]);
	return payload;
}

async function refusal(data: Record<string, unknown>): Promise<string> {
	try {
		await rulesPayload({ schema: 1, ...data });
	} catch (error) {
		expect(error).toBeInstanceOf(WordPressError);
		expect(error).toMatchObject({ kind: 'invalid-response', status: 200 });
		return (error as WordPressError).message;
	}
	throw new Error('expected the payload to be refused');
}

describe('fetchRules', () => {
	test("reads the contract's example payload", async () => {
		const { client, requests } = clientAnswering(() => json(PAYLOAD));
		expect(await fetchRules(client)).toEqual({ modified: true, payload: PAYLOAD });
		expect(requests[0]?.url).toBe('https://cms.example.com/wp-json/wpdoctor/v1/redirects');
		expect(requests[0]?.headers.has('If-None-Match')).toBe(false);
	});

	test('asks with the version it holds, and a 304 means nothing changed', async () => {
		const { client, requests } = clientAnswering(() => new Response(null, { status: 304 }));
		expect(await fetchRules(client, PAYLOAD.version)).toEqual({ modified: false });
		expect(requests[0]?.headers.get('If-None-Match')).toBe(`"${PAYLOAD.version}"`);
	});

	test('refuses another schema', async () => {
		const { client } = clientAnswering(() => json({ ...PAYLOAD, schema: 2 }));
		await expect(fetchRules(client)).rejects.toMatchObject({ kind: 'schema' });
	});

	test('refuses an invalid payload', async () => {
		const { client } = clientAnswering(() => json({ ...PAYLOAD, version: 'f'.repeat(64) }));
		await expect(fetchRules(client)).rejects.toMatchObject({ kind: 'invalid-response' });
	});

	test("passes WordPress's refusal on", async () => {
		const { client } = clientAnswering(() =>
			json({ code: 'wpdoctor_signature_invalid', message: 'No.', data: { status: 401, signature: 'expired' } }, 401),
		);
		await expect(fetchRules(client)).rejects.toMatchObject({ kind: 'unauthorized', signature: 'expired' });
	});

	test('the route and the reasons are those of the contract', () => {
		expect(RULES_ROUTE).toBe('wpdoctor/v1/redirects');
		expect(Object.keys(PAYLOAD.skipped.byReason)).toEqual([...SKIP_REASONS]);
	});
});

describe('the version', () => {
	test("is the SHA-256 of the rules' JSON, as in the example", async () => {
		expect(await rulesVersion(PAYLOAD.rules)).toBe(PAYLOAD.version);
	});

	test('a payload changed on the way is refused', async () => {
		const message = await refusal(
			changed((copy) => {
				const [first] = copy.rules as { target: string }[];
				if (first !== undefined) {
					first.target = 'https://elsewhere.example.net/';
				}
			}),
		);
		expect(message).toBe(
			"WordPress's rules aren't in the form this package reads: version isn't the SHA-256 of the rules: the payload was changed or cut short on the way.",
		);
	});

	test('a payload with rules missing is refused', async () => {
		const message = await refusal(changed((copy) => (copy.rules as unknown[]).pop()));
		expect(message).toContain("version isn't the SHA-256 of the rules");
	});

	test.each([['A'.repeat(64)], ['abc'], [42]])('%s is not a version', async (version) => {
		expect(await refusal(changed((copy) => (copy.version = version)))).toContain(
			`version ${JSON.stringify(version)} isn't 64 lowercase hex digits`,
		);
	});
});

describe('the payload', () => {
	test('with no rules', async () => {
		const empty = {
			schema: 1,
			version: await rulesVersion([]),
			generatedAt: '2027-01-01T00:00:00Z',
			rules: [],
			skipped: { total: 0, byReason: { condition: 0, action: 0, code: 0, 'empty-target': 0 } },
		};
		expect(await rulesPayload(empty)).toEqual(empty);
	});

	test('a field missing, and one the contract does not know', async () => {
		const message = await refusal(
			changed((copy) => {
				delete copy.generatedAt;
				copy.next = 'page 2';
			}),
		);
		expect(message).toContain('the payload has no generatedAt');
		expect(message).toContain("the payload has fields the contract doesn't know: next");
	});

	test.each([['2027-01-01 00:00:00'], ['2027-01-01T00:00:00+00:00'], [1798761600]])(
		'generatedAt %s',
		async (generatedAt) => {
			expect(await refusal(changed((copy) => (copy.generatedAt = generatedAt)))).toContain(
				`generatedAt ${JSON.stringify(generatedAt)} isn't a UTC time to the second`,
			);
		},
	);

	test('rules that are not a list', async () => {
		expect(await refusal(changed((copy) => (copy.rules = {})))).toContain("rules isn't a list");
	});

	test('only the first three problems are listed', async () => {
		const message = await refusal(
			changed((copy) => {
				copy.version = 'x';
				copy.generatedAt = 'x';
				copy.rules = 'x';
				copy.skipped = 'x';
				copy.extra = 'x';
			}),
		);
		expect(message).toBe(
			"WordPress's rules aren't in the form this package reads: the payload has fields the contract doesn't know: extra; version \"x\" isn't 64 lowercase hex digits; generatedAt \"x\" isn't a UTC time to the second; and 2 more.",
		);
	});
});

describe('a rule', () => {
	test('that is not an object', async () => {
		expect(await refusal(changed((copy) => (copy.rules = [null])))).toContain("rule 0 isn't an object");
	});

	test('with a field missing, and one the contract does not know', async () => {
		const message = await refusal(
			await withRule((rule) => {
				delete rule.key;
				rule.enabled = true;
			}),
		);
		expect(message).toContain('rule 0 has no key');
		expect(message).toContain("rule 0 has fields the contract doesn't know: enabled");
	});

	test.each<[string, unknown]>([
		['id', '6'],
		['id', 6.5],
		['source', null],
		['key', 1],
		['target', false],
		['status', 200],
		['status', 400],
		['status', 301.5],
		['status', '301'],
		['regex', 'false'],
		['ignoreCase', 0],
		['ignoreTrailing', null],
		['query', 'exactly'],
		['query', 1],
	])('with %s %j', async (field, value) => {
		const message = await refusal(await withRule((rule) => (rule[field] = value)));
		expect(message).toContain(`rule 0 has an invalid ${field}: ${JSON.stringify(value)}`);
	});

	test.each([300, 399])('with status %i', async (status) => {
		const payload = await withRule((rule) => (rule.status = status));
		expect((await rulesPayload({ schema: 1, ...payload })).rules[0]?.status).toBe(status);
	});
});

describe('the skipped counts', () => {
	test('that are not an object', async () => {
		expect(await refusal(changed((copy) => (copy.skipped = [])))).toContain("skipped isn't an object");
	});

	test('without byReason', async () => {
		const message = await refusal(changed((copy) => (copy.skipped = { total: 0 })));
		expect(message).toContain('skipped has no byReason');
		expect(message).toContain("skipped.byReason isn't an object");
	});

	test('with a reason missing, and one the contract does not know', async () => {
		const message = await refusal(
			changed((copy) => {
				copy.skipped = { total: 0, byReason: { condition: 0, action: 0, code: 0, disabled: 0 } };
			}),
		);
		expect(message).toContain('skipped.byReason has no empty-target');
		expect(message).toContain("skipped.byReason has fields the contract doesn't know: disabled");
	});

	test.each([[-1], [1.5], ['1']])('with a count of %j', async (count) => {
		const message = await refusal(
			changed((copy) => {
				copy.skipped = { total: 1, byReason: { condition: count, action: 0, code: 0, 'empty-target': 0 } };
			}),
		);
		expect(message).toContain('skipped.byReason has a count that is not a whole number');
	});

	test('with a total that is not their sum', async () => {
		const message = await refusal(
			changed((copy) => {
				(copy.skipped as { total: number }).total = 5;
			}),
		);
		expect(message).toContain("skipped.total 5 isn't the sum of skipped.byReason");
	});
});
