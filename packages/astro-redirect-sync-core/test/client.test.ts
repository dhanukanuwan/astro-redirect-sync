import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import vectors from '../../../contract/signing.json' with { type: 'json' };
import {
	SIGNATURE_HEADER,
	TIMESTAMP_HEADER,
	WordPressError,
	verify,
	wordpressClient,
	type WordPressClientOptions,
} from '../src/index.js';

const SECRET = 'contract-test-secret-0123456789abcdef';
// 2027-01-01T00:00:00Z, the time the contract's vectors are signed at.
const NOW = 1798761600;
const ROUTE = 'wpdoctor/v1/redirects';
const PAYLOAD = { schema: 1, version: 'a'.repeat(64), rules: [] };

interface Sent {
	/** When it was sent, in milliseconds on the faked clock. */
	at: number;
	url: URL;
	method: string;
	headers: Headers;
	body: string | undefined;
	redirect: RequestRedirect | undefined;
	signal: AbortSignal;
}

/** A fake `fetch` that records each request and answers with `answer`. */
function fakeFetch(answer: (sent: Sent, index: number) => Response | Promise<Response>) {
	const sent: Sent[] = [];
	const fetch = vi.fn((input: string | URL | Request, init?: RequestInit): Promise<Response> => {
		const request: Sent = {
			at: Date.now(),
			url: new URL(input instanceof Request ? input.url : input),
			method: init?.method ?? 'GET',
			headers: new Headers(init?.headers),
			body: typeof init?.body === 'string' ? init.body : undefined,
			redirect: init?.redirect,
			signal: init?.signal ?? new AbortController().signal,
		};
		sent.push(request);
		return Promise.resolve(answer(request, sent.length - 1));
	});
	return { fetch, sent };
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json; charset=UTF-8', ...headers },
	});
}

/** A request that never answers: it fails only when its signal aborts, as `fetch` does. */
function hang(sent: Sent): Promise<Response> {
	return new Promise((_resolve, reject) => {
		sent.signal.addEventListener('abort', () => {
			reject(new DOMException('This operation was aborted', 'AbortError'));
		});
	});
}

/** A 200 whose body never ends: it errors only when the request's signal aborts. */
function hangingBody(sent: Sent): Response {
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(new TextEncoder().encode('{"schema":1,'));
			sent.signal.addEventListener('abort', () => {
				controller.error(new DOMException('This operation was aborted', 'AbortError'));
			});
		},
	});
	return new Response(body, { status: 200 });
}

function client(fetch: typeof globalThis.fetch, options: Partial<WordPressClientOptions> = {}) {
	return wordpressClient({ url: 'https://cms.example.com', auth: { secret: SECRET }, fetch, ...options });
}

// Kept before the timers are faked: settle() yields to the real event loop with it.
const realSetTimeout = globalThis.setTimeout;

/**
 * Waits for a request while moving the faked clock on in small steps. Web Crypto's signing
 * finishes on a real thread, not on the faked clock, so the clock can't be moved in one jump:
 * each step first lets real work finish.
 */
async function settle<T>(promise: Promise<T>, step = 50): Promise<T> {
	let done = false;
	promise.then(
		() => (done = true),
		() => (done = true),
	);
	// The callbacks above set done between the awaits, which the type checker can't see.
	const settled = (): boolean => done;
	while (!settled()) {
		await new Promise((resolve) => realSetTimeout(resolve, 0));
		if (!settled()) {
			await vi.advanceTimersByTimeAsync(step);
		}
	}
	return promise;
}

async function failure(promise: Promise<unknown>): Promise<WordPressError> {
	try {
		await promise;
	} catch (error) {
		if (error instanceof WordPressError) {
			return error;
		}
		throw error;
	}
	throw new Error('expected the request to fail');
}

function contractSignature(name: string): string {
	const vector = vectors.sign.find((candidate) => candidate.name === name);
	if (vector === undefined) {
		throw new Error(`no signing vector named "${name}"`);
	}
	return vector.signature;
}

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
	vi.setSystemTime(NOW * 1000);
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe('a 200 answer', () => {
	test('gives the payload and its ETag', async () => {
		const { fetch, sent } = fakeFetch(() => json(PAYLOAD, 200, { ETag: `"${PAYLOAD.version}"` }));
		const result = await client(fetch).get(ROUTE, { schema: 1 });
		expect(result).toEqual({ status: 200, data: PAYLOAD, etag: `"${PAYLOAD.version}"` });
		expect(sent).toHaveLength(1);
		expect(sent[0]?.url.href).toBe('https://cms.example.com/wp-json/wpdoctor/v1/redirects');
		expect(sent[0]?.method).toBe('GET');
		expect(sent[0]?.redirect).toBe('manual');
		expect(sent[0]?.headers.get('Accept')).toBe('application/json');
		expect(sent[0]?.headers.has('If-None-Match')).toBe(false);
	});

	test('an answer without an ETag gives null', async () => {
		const { fetch } = fakeFetch(() => json(PAYLOAD));
		expect(await client(fetch).get(ROUTE, { schema: 1 })).toMatchObject({ status: 200, etag: null });
	});

	test('uses the global fetch by default', async () => {
		const { fetch, sent } = fakeFetch(() => json(PAYLOAD));
		vi.stubGlobal('fetch', fetch);
		await wordpressClient({ url: 'https://cms.example.com', auth: { secret: SECRET } }).get(ROUTE, { schema: 1 });
		expect(sent).toHaveLength(1);
	});
});

describe('signing', () => {
	test('signs the request as the contract does', async () => {
		const { fetch, sent } = fakeFetch(() => json(PAYLOAD));
		await client(fetch).get(ROUTE, { schema: 1 });
		const headers = sent[0]?.headers;
		expect(headers?.get(TIMESTAMP_HEADER)).toBe(String(NOW));
		expect(headers?.get(SIGNATURE_HEADER)).toBe(contractSignature('rules read from the frontend, no body'));
		expect(headers?.has('Authorization')).toBe(false);
	});

	test('a WordPress in a subfolder signs the subfolder', async () => {
		const { fetch, sent } = fakeFetch(() => json(PAYLOAD));
		await client(fetch, { url: 'https://example.com/cms' }).get(ROUTE, { schema: 1 });
		expect(sent[0]?.url.href).toBe('https://example.com/cms/wp-json/wpdoctor/v1/redirects');
		expect(sent[0]?.headers.get(SIGNATURE_HEADER)).toBe(
			contractSignature('WordPress in a subfolder: the whole path is signed'),
		);
	});

	test('a rest_route root puts the route in the query string, and signs it', async () => {
		const { fetch, sent } = fakeFetch(() => json(PAYLOAD));
		await client(fetch, { url: 'https://example.com', restUrl: 'https://example.com/?rest_route=/' }).get(ROUTE, {
			schema: 1,
		});
		expect(sent[0]?.url.href).toBe('https://example.com/?rest_route=/wpdoctor/v1/redirects');
		expect(sent[0]?.headers.get(SIGNATURE_HEADER)).toBe(
			contractSignature('rules read on a site with plain permalinks: the query string is signed'),
		);
	});

	test('the signature covers the URL as it is sent', async () => {
		const { fetch, sent } = fakeFetch(() => json(PAYLOAD));
		await client(fetch, { restUrl: 'https://cms.example.com/index.php?lang=sv&rest_route=' }).get(ROUTE, {
			schema: 1,
		});
		const request = sent[0];
		expect(request?.url.href).toBe('https://cms.example.com/index.php?rest_route=/wpdoctor/v1/redirects&lang=sv');
		const result = await verify(SECRET, {
			method: 'GET',
			path: `${request?.url.pathname ?? ''}${request?.url.search ?? ''}`,
			timestamp: request?.headers.get(TIMESTAMP_HEADER) ?? null,
			signature: request?.headers.get(SIGNATURE_HEADER) ?? null,
		});
		expect(result).toBe('valid');
	});

	test('the retry is signed again, at its own time', async () => {
		const { fetch, sent } = fakeFetch((_request, index) => {
			if (index === 0) {
				throw new TypeError('fetch failed');
			}
			return json(PAYLOAD);
		});
		await settle(client(fetch, { retryDelay: 1500 }).get(ROUTE, { schema: 1 }));
		const [first, second] = sent.map((request) => Number(request.headers.get(TIMESTAMP_HEADER)));
		expect(first).toBe(NOW);
		expect(second).toBeGreaterThan(NOW);
	});
});

describe('Application Passwords', () => {
	test('are sent with HTTP Basic auth, in UTF-8, and nothing is signed', async () => {
		const { fetch, sent } = fakeFetch(() => json(PAYLOAD));
		await client(fetch, { auth: { username: 'rédaction', applicationPassword: 'abcd efgh ijkl mnop' } }).get(ROUTE, {
			schema: 1,
		});
		const headers = sent[0]?.headers;
		// printf 'rédaction:abcd efgh ijkl mnop' | base64
		expect(headers?.get('Authorization')).toBe('Basic csOpZGFjdGlvbjphYmNkIGVmZ2ggaWprbCBtbm9w');
		expect(headers?.has(TIMESTAMP_HEADER)).toBe(false);
		expect(headers?.has(SIGNATURE_HEADER)).toBe(false);
	});

	test('a 401 names the Application Password', async () => {
		const { fetch } = fakeFetch(() =>
			json({ code: 'incorrect_password', message: 'The provided password is an invalid application password.' }, 401),
		);
		const error = await failure(
			client(fetch, { auth: { username: 'editor', applicationPassword: 'wrong' } }).get(ROUTE, { schema: 1 }),
		);
		expect(error.kind).toBe('unauthorized');
		expect(error.code).toBe('incorrect_password');
		expect(error.message).toBe(
			'WordPress refused the Application Password (401 incorrect_password). It said: The provided password is an invalid application password.',
		);
	});
});

describe('a 304 answer', () => {
	test('sends If-None-Match and says the payload is current', async () => {
		const { fetch, sent } = fakeFetch(() => new Response(null, { status: 304 }));
		const result = await client(fetch).get(ROUTE, { schema: 1, ifNoneMatch: `"${PAYLOAD.version}"` });
		expect(result).toEqual({ status: 304 });
		expect(sent[0]?.headers.get('If-None-Match')).toBe(`"${PAYLOAD.version}"`);
	});
});

describe('a 401 answer', () => {
	function refusal(signature: string) {
		return json(
			{
				code: 'wpdoctor_signature_invalid',
				message: 'The request signature is not valid.',
				data: { status: 401, signature },
			},
			401,
		);
	}

	test.each([
		[
			'expired',
			"WordPress refused the signature as too old: this server's clock is more than 5 minutes behind WordPress's.",
		],
		[
			'future',
			"WordPress refused the signature as too new: this server's clock is more than 5 minutes ahead of WordPress's.",
		],
		['bad-signature', 'WordPress refused the signature: the secret here differs from the one in WordPress.'],
		['malformed', "WordPress found the request's signature headers malformed."],
	])('for a signature that is %s', async (signature, message) => {
		const { fetch, sent } = fakeFetch(() => refusal(signature));
		const error = await failure(client(fetch).get(ROUTE, { schema: 1 }));
		expect(error).toMatchObject({
			kind: 'unauthorized',
			status: 401,
			code: 'wpdoctor_signature_invalid',
			signature,
			attempts: 1,
			message,
		});
		expect(sent).toHaveLength(1);
	});

	test('for a signature result the client does not know', async () => {
		const { fetch } = fakeFetch(() => refusal('valid'));
		const error = await failure(client(fetch).get(ROUTE, { schema: 1 }));
		expect(error.signature).toBeUndefined();
		expect(error.message).toBe(
			'WordPress refused the signed request (401 wpdoctor_signature_invalid). It said: The request signature is not valid.',
		);
	});

	test('when WordPress has no secret', async () => {
		const { fetch } = fakeFetch(() =>
			json({ code: 'wpdoctor_no_secret', message: 'No secret.', data: { status: 401 } }, 401),
		);
		const error = await failure(client(fetch).get(ROUTE, { schema: 1 }));
		expect(error).toMatchObject({ kind: 'unauthorized', code: 'wpdoctor_no_secret' });
		expect(error.message).toBe(
			"WordPress has no secret set, or one shorter than 32 characters, so it can't check the signature.",
		);
	});

	test('with a body that is not a WordPress error', async () => {
		const { fetch } = fakeFetch(() => new Response('<h1>Unauthorized</h1>', { status: 401 }));
		const error = await failure(client(fetch).get(ROUTE, { schema: 1 }));
		expect(error).toMatchObject({ kind: 'unauthorized', status: 401, code: undefined });
		expect(error.message).toBe('WordPress refused the signed request (401).');
	});

	test('with a JSON body that is not an object', async () => {
		const { fetch } = fakeFetch(() => json(['no'], 401));
		const error = await failure(client(fetch).get(ROUTE, { schema: 1 }));
		expect(error.message).toBe('WordPress refused the signed request (401).');
	});
});

describe('other refusals', () => {
	test('403 is forbidden, and not retried', async () => {
		const { fetch, sent } = fakeFetch(() =>
			json({ code: 'rest_forbidden', message: 'Sorry, you are not allowed to do that.', data: { status: 403 } }, 403),
		);
		const error = await failure(client(fetch).get(ROUTE, { schema: 1 }));
		expect(error).toMatchObject({ kind: 'forbidden', status: 403, code: 'rest_forbidden' });
		expect(error.message).toBe(
			"WordPress refused the request (403 rest_forbidden): the user isn't allowed to do this: Sorry, you are not allowed to do that.",
		);
		expect(sent).toHaveLength(1);
	});

	test('404 is an HTTP error, and not retried', async () => {
		const { fetch, sent } = fakeFetch(() =>
			json({ code: 'rest_no_route', message: 'No route was found matching the URL and request method.' }, 404),
		);
		const error = await failure(client(fetch).get(ROUTE, { schema: 1 }));
		expect(error).toMatchObject({ kind: 'http', status: 404, code: 'rest_no_route' });
		expect(error.message).toBe(
			'WordPress answered 404 rest_no_route: No route was found matching the URL and request method.',
		);
		expect(sent).toHaveLength(1);
	});

	test('a redirect is not followed', async () => {
		const { fetch, sent } = fakeFetch(
			() => new Response(null, { status: 301, headers: { Location: 'https://www.cms.example.com/wp-json/' } }),
		);
		const error = await failure(client(fetch).get(ROUTE, { schema: 1 }));
		expect(error).toMatchObject({
			kind: 'redirect',
			status: 301,
			location: 'https://www.cms.example.com/wp-json/',
		});
		expect(error.message).toBe(
			'WordPress redirected https://cms.example.com/wp-json/wpdoctor/v1/redirects to https://www.cms.example.com/wp-json/ (301): set the WordPress URL to the address it redirects to.',
		);
		expect(sent).toHaveLength(1);
	});

	test('a redirect without a Location', async () => {
		const { fetch } = fakeFetch(() => new Response(null, { status: 302 }));
		const error = await failure(client(fetch).get(ROUTE, { schema: 1 }));
		expect(error.location).toBeUndefined();
		expect(error.message).toContain('to another address (302)');
	});

	test("WordPress's own message is cut short", async () => {
		const { fetch } = fakeFetch(() => json({ code: 'x', message: `${'word '.repeat(100)}\n\nend` }, 400));
		const error = await failure(client(fetch).get(ROUTE, { schema: 1 }));
		const said = error.message.slice('WordPress answered 400 x: '.length);
		expect(said).toHaveLength(300);
		expect(said.endsWith('…')).toBe(true);
	});

	test('an error with only a code, or only a message', async () => {
		const { fetch: codeOnly } = fakeFetch(() => json({ code: 'rest_invalid_param' }, 400));
		expect((await failure(client(codeOnly).get(ROUTE, { schema: 1 }))).message).toBe(
			'WordPress answered 400 rest_invalid_param.',
		);
		const { fetch: messageOnly } = fakeFetch(() => json({ message: 'Invalid parameter.' }, 400));
		expect((await failure(client(messageOnly).get(ROUTE, { schema: 1 }))).message).toBe(
			'WordPress answered 400: Invalid parameter.',
		);
	});

	test('an Application Password refused without an error code', async () => {
		const { fetch } = fakeFetch(() => new Response('', { status: 401 }));
		const auth = { username: 'editor', applicationPassword: 'wrong' };
		expect((await failure(client(fetch, { auth }).get(ROUTE, { schema: 1 }))).message).toBe(
			'WordPress refused the Application Password (401).',
		);
	});

	test('an error without a code or message', async () => {
		const { fetch } = fakeFetch(() => new Response('', { status: 418 }));
		const error = await failure(client(fetch).get(ROUTE, { schema: 1 }));
		expect(error.message).toBe('WordPress answered 418.');
	});
});

describe('timeouts and retries', () => {
	test('a request that never answers times out, and is tried once more', async () => {
		const { fetch, sent } = fakeFetch(hang);
		const started = Date.now();
		const error = await failure(settle(client(fetch).get(ROUTE, { schema: 1 })));
		expect(error).toMatchObject({ kind: 'timeout', attempts: 2, status: undefined });
		expect(error.message).toBe(
			"WordPress didn't answer https://cms.example.com/wp-json/wpdoctor/v1/redirects within 6 s. (tried twice)",
		);
		expect(error.cause).toBeInstanceOf(DOMException);
		expect(sent).toHaveLength(2);
		// From before the first attempt: its timeout starts before the request is signed, and fake
		// time moves on while Web Crypto signs, so the first request's own time can be late.
		expect((sent[1]?.at ?? 0) - started).toBeGreaterThanOrEqual(6000 + 500);
	});

	test('the timeout covers the body: a body that never ends times out, and the retry succeeds', async () => {
		const { fetch, sent } = fakeFetch((request, index) => (index === 0 ? hangingBody(request) : json(PAYLOAD)));
		expect(await settle(client(fetch).get(ROUTE, { schema: 1 }))).toMatchObject({ status: 200, data: PAYLOAD });
		expect(sent).toHaveLength(2);
	});

	test('the timeout and the pause can be set', async () => {
		const { fetch, sent } = fakeFetch(hang);
		const started = Date.now();
		const error = await failure(
			settle(client(fetch, { timeout: 1000, retryDelay: 2000 }).get(ROUTE, { schema: 1 }), 10),
		);
		expect(error.message).toContain('within 1 s');
		const [first, second] = sent;
		// The lower bound from before the first attempt, as in the test above.
		expect((second?.at ?? 0) - started).toBeGreaterThanOrEqual(1000 + 2000);
		expect((second?.at ?? 0) - (first?.at ?? 0)).toBeLessThan(3200);
		expect(Date.now() - started).toBeLessThan(4400);
	});

	test('a connection failure is tried once more', async () => {
		const { fetch, sent } = fakeFetch((_request, index) => {
			if (index === 0) {
				throw new TypeError('fetch failed');
			}
			return json(PAYLOAD);
		});
		expect(await settle(client(fetch).get(ROUTE, { schema: 1 }))).toMatchObject({ status: 200 });
		expect(sent).toHaveLength(2);
	});

	test('two connection failures fail', async () => {
		const { fetch } = fakeFetch(() => {
			throw new TypeError('fetch failed');
		});
		const error = await failure(settle(client(fetch).get(ROUTE, { schema: 1 })));
		expect(error).toMatchObject({ kind: 'network', attempts: 2 });
		expect(error.message).toBe("Couldn't reach WordPress at https://cms.example.com: fetch failed (tried twice)");
		expect(error.cause).toBeInstanceOf(TypeError);
	});

	test('a failure that is not an Error is still a network failure', async () => {
		const fetch = vi.fn<typeof globalThis.fetch>(
			// eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- a fetch of another runtime, or a polyfill, may reject with anything
			() => Promise.reject('connection reset'),
		);
		const error = await failure(settle(client(fetch).get(ROUTE, { schema: 1 })));
		expect(error.message).toBe("Couldn't reach WordPress at https://cms.example.com: connection reset (tried twice)");
	});

	test('a 5xx answer is tried once more', async () => {
		const { fetch, sent } = fakeFetch((_request, index) =>
			index === 0 ? new Response('<html>Bad gateway</html>', { status: 502 }) : json(PAYLOAD),
		);
		expect(await settle(client(fetch).get(ROUTE, { schema: 1 }))).toMatchObject({ status: 200 });
		expect(sent).toHaveLength(2);
	});

	test('two 503 answers fail, with what WordPress said', async () => {
		const { fetch, sent } = fakeFetch(() =>
			json(
				{
					code: 'wpdoctor_rules_unavailable',
					message: "Redirection's rules can't be read right now.",
					data: { status: 503 },
				},
				503,
			),
		);
		const error = await failure(settle(client(fetch).get(ROUTE, { schema: 1 })));
		expect(error).toMatchObject({ kind: 'http', status: 503, code: 'wpdoctor_rules_unavailable', attempts: 2 });
		expect(error.message).toBe(
			"WordPress answered 503 wpdoctor_rules_unavailable: Redirection's rules can't be read right now. (tried twice)",
		);
		expect(sent).toHaveLength(2);
	});
});

describe('answers that are not payloads', () => {
	test('malformed JSON is an invalid response, and not retried', async () => {
		const { fetch, sent } = fakeFetch(
			() => new Response('{"schema":1,', { status: 200, headers: { 'Content-Type': 'application/json' } }),
		);
		const error = await failure(client(fetch).get(ROUTE, { schema: 1 }));
		expect(error).toMatchObject({ kind: 'invalid-response', status: 200 });
		expect(error.message).toBe(
			"WordPress's answer from https://cms.example.com/wp-json/wpdoctor/v1/redirects isn't JSON (Content-Type: application/json).",
		);
		expect(error.cause).toBeInstanceOf(SyntaxError);
		expect(sent).toHaveLength(1);
	});

	test('an HTML page is an invalid response', async () => {
		const { fetch } = fakeFetch(() => {
			const response = new Response('<!doctype html><title>Checking your browser</title>', { status: 200 });
			response.headers.delete('Content-Type');
			return response;
		});
		const error = await failure(client(fetch).get(ROUTE, { schema: 1 }));
		expect(error.message).toContain("isn't JSON (Content-Type: none).");
	});

	test('an unknown schema is refused', async () => {
		const { fetch, sent } = fakeFetch(() => json({ ...PAYLOAD, schema: 2 }));
		const error = await failure(client(fetch).get(ROUTE, { schema: 1 }));
		expect(error).toMatchObject({ kind: 'schema', status: 200 });
		expect(error.message).toBe(
			'WordPress answered with schema 2, and this package reads schema 1. Update the WordPress plugin and the Astro packages to versions that match.',
		);
		expect(sent).toHaveLength(1);
	});

	test('a schema that is not a number is refused', async () => {
		const { fetch } = fakeFetch(() => json({ ...PAYLOAD, schema: '1' }));
		const error = await failure(client(fetch).get(ROUTE, { schema: 1 }));
		expect(error.kind).toBe('schema');
		expect(error.message).toContain('WordPress answered with schema "1"');
	});

	test.each([
		['an object without a schema', { rules: [] }],
		['a list', [1, 2]],
		['null', null],
	])('%s is refused', async (_name, body) => {
		const { fetch } = fakeFetch(() => json(body));
		const error = await failure(client(fetch).get(ROUTE, { schema: 1 }));
		expect(error.kind).toBe('schema');
		expect(error.message).toBe(
			"WordPress's answer from https://cms.example.com/wp-json/wpdoctor/v1/redirects isn't a WPDoctor payload: it has no schema.",
		);
	});
});

describe('a POST', () => {
	const REPORT = 'wpdoctor/v1/redirects/report';
	const BODY = { id: '0'.repeat(32), error: 'storage', message: 'The store refused the rules.' };

	test('sends the body as JSON, signed over the body, and gives the answer', async () => {
		const { fetch, sent } = fakeFetch(() => json({ recorded: true }));
		const result = await client(fetch).post(REPORT, BODY);
		expect(result).toEqual({ status: 200, data: { recorded: true } });
		expect(sent).toHaveLength(1);
		const request = sent[0];
		expect(request?.url.href).toBe('https://cms.example.com/wp-json/wpdoctor/v1/redirects/report');
		expect(request?.method).toBe('POST');
		expect(request?.redirect).toBe('manual');
		expect(request?.body).toBe(JSON.stringify(BODY));
		expect(request?.headers.get('Content-Type')).toBe('application/json');
		expect(request?.headers.get('Accept')).toBe('application/json');
		expect(
			await verify(
				SECRET,
				{
					method: 'POST',
					path: '/wp-json/wpdoctor/v1/redirects/report',
					body: JSON.stringify(BODY),
					timestamp: request?.headers.get(TIMESTAMP_HEADER) ?? null,
					signature: request?.headers.get(SIGNATURE_HEADER) ?? null,
				},
				NOW,
			),
		).toBe('valid');
	});

	test('signs the query of a rest_route root too', async () => {
		const { fetch, sent } = fakeFetch(() => json({ recorded: true }));
		await client(fetch, { url: 'https://example.com', restUrl: 'https://example.com/?rest_route=/' }).post(
			REPORT,
			BODY,
		);
		const request = sent[0];
		expect(request?.url.href).toBe('https://example.com/?rest_route=/wpdoctor/v1/redirects/report');
		expect(
			await verify(
				SECRET,
				{
					method: 'POST',
					path: '/?rest_route=/wpdoctor/v1/redirects/report',
					body: JSON.stringify(BODY),
					timestamp: request?.headers.get(TIMESTAMP_HEADER) ?? null,
					signature: request?.headers.get(SIGNATURE_HEADER) ?? null,
				},
				NOW,
			),
		).toBe('valid');
	});

	test('any 2xx is an answer', async () => {
		const { fetch } = fakeFetch(() => json({ recorded: true }, 201));
		expect(await client(fetch).post(REPORT, BODY)).toEqual({ status: 201, data: { recorded: true } });
	});

	test("a refusal is an error with WordPress's code, and isn't tried again", async () => {
		const { fetch, sent } = fakeFetch(() =>
			json({ code: 'wpdoctor_report_stale', message: 'A newer notify was sent.', data: { status: 409 } }, 409),
		);
		const error = await failure(client(fetch).post(REPORT, BODY));
		expect(error.kind).toBe('http');
		expect(error.status).toBe(409);
		expect(error.code).toBe('wpdoctor_report_stale');
		expect(error.message).toBe('WordPress answered 409 wpdoctor_report_stale: A newer notify was sent.');
		expect(sent).toHaveLength(1);
	});

	test('a refused signature says why', async () => {
		const { fetch } = fakeFetch(() =>
			json(
				{ code: 'wpdoctor_signature_invalid', message: 'No.', data: { status: 401, signature: 'bad-signature' } },
				401,
			),
		);
		const error = await failure(client(fetch).post(REPORT, BODY));
		expect(error.kind).toBe('unauthorized');
		expect(error.signature).toBe('bad-signature');
	});

	test('a 5xx is tried again, signed again', async () => {
		vi.useRealTimers();
		const { fetch, sent } = fakeFetch((_sent, index) => (index === 0 ? json({}, 503) : json({ recorded: true })));
		const result = await client(fetch, { retryDelay: 0 }).post(REPORT, BODY);
		expect(result.data).toEqual({ recorded: true });
		expect(sent).toHaveLength(2);
		expect(sent[1]?.body).toBe(JSON.stringify(BODY));
		expect(sent[1]?.headers.get(SIGNATURE_HEADER)).toMatch(/^sha256=[0-9a-f]{64}$/);
	});

	test("an answer that isn't JSON is invalid", async () => {
		const { fetch } = fakeFetch(
			() => new Response('<html>', { status: 200, headers: { 'Content-Type': 'text/html' } }),
		);
		const error = await failure(client(fetch).post(REPORT, BODY));
		expect(error.kind).toBe('invalid-response');
	});

	test('a redirect is not followed', async () => {
		const { fetch } = fakeFetch(
			() => new Response(null, { status: 301, headers: { Location: 'https://www.example.com/' } }),
		);
		const error = await failure(client(fetch).post(REPORT, BODY));
		expect(error.kind).toBe('redirect');
		expect(error.location).toBe('https://www.example.com/');
	});

	test('with an Application Password, it sends Basic auth and no signature', async () => {
		const { fetch, sent } = fakeFetch(() => json({ recorded: true }));
		await client(fetch, { auth: { username: 'editor', applicationPassword: 'abcd efgh' } }).post(REPORT, BODY);
		expect(sent[0]?.headers.get('Authorization')).toMatch(/^Basic /);
		expect(sent[0]?.headers.has(SIGNATURE_HEADER)).toBe(false);
	});
});

describe('URLs', () => {
	test('the REST root defaults to wp-json under the site', () => {
		const { fetch } = fakeFetch(() => json(PAYLOAD));
		expect(client(fetch, { url: 'https://example.com/cms/' }).restUrl.href).toBe('https://example.com/cms/wp-json/');
		expect(client(fetch).endpoint(ROUTE).href).toBe('https://cms.example.com/wp-json/wpdoctor/v1/redirects');
	});

	test('a REST root of its own, with or without its trailing slash', () => {
		const { fetch } = fakeFetch(() => json(PAYLOAD));
		expect(client(fetch, { restUrl: 'https://cms.example.com/api' }).endpoint(ROUTE).href).toBe(
			'https://cms.example.com/api/wpdoctor/v1/redirects',
		);
		expect(client(fetch, { restUrl: new URL('https://cms.example.com/api/') }).endpoint(`/${ROUTE}`).href).toBe(
			'https://cms.example.com/api/wpdoctor/v1/redirects',
		);
	});

	test('a rest_route root without its slash, or as a bare parameter', () => {
		const { fetch } = fakeFetch(() => json(PAYLOAD));
		expect(client(fetch, { restUrl: 'https://example.com/?rest_route=/base' }).endpoint(ROUTE).href).toBe(
			'https://example.com/?rest_route=/base/wpdoctor/v1/redirects',
		);
		expect(client(fetch, { restUrl: 'https://example.com/?a=1&rest_route&b=2' }).endpoint(ROUTE).href).toBe(
			'https://example.com/?rest_route=/wpdoctor/v1/redirects&a=1&b=2',
		);
	});

	test('the REST root it reports is a copy', () => {
		const { fetch } = fakeFetch(() => json(PAYLOAD));
		const wordpress = client(fetch);
		wordpress.restUrl.pathname = '/elsewhere/';
		expect(wordpress.endpoint(ROUTE).href).toBe('https://cms.example.com/wp-json/wpdoctor/v1/redirects');
	});
});

describe('options', () => {
	const fetch = vi.fn<typeof globalThis.fetch>();

	test.each<[string, Partial<WordPressClientOptions>, string]>([
		['a URL that is not one', { url: 'cms.example.com' }, "url isn't a URL: cms.example.com"],
		['a URL that is not http', { url: 'ftp://cms.example.com' }, 'url must be an http or https URL'],
		['a URL with a fragment', { url: 'https://cms.example.com/#top' }, "url can't have a fragment"],
		['a URL with a query string', { url: 'https://cms.example.com/?lang=sv' }, "url can't have a query string"],
		['a REST root that is not a URL', { restUrl: '/wp-json/' }, "restUrl isn't a URL: /wp-json/"],
		['an empty secret', { auth: { secret: '' } }, 'auth.secret is empty.'],
		['no username', { auth: { username: '', applicationPassword: 'x' } }, 'auth needs both'],
		['no Application Password', { auth: { username: 'x', applicationPassword: '' } }, 'auth needs both'],
		['a negative timeout', { timeout: -1 }, 'timeout must be a number of milliseconds: -1'],
		['a pause that is not a number', { retryDelay: Number.NaN }, 'retryDelay must be a number of milliseconds: NaN'],
	])('refuses %s', (_name, options, message) => {
		expect(() => client(fetch, options)).toThrow(message);
		expect(() => client(fetch, options)).toThrow(TypeError);
	});
});

describe('WordPressError', () => {
	test('defaults to one attempt and no details', () => {
		const error = new WordPressError('http', 'WordPress answered 500.');
		expect(error).toBeInstanceOf(Error);
		expect(error).toMatchObject({ name: 'WordPressError', kind: 'http', attempts: 1, status: undefined });
		expect('cause' in error).toBe(false);
	});
});
