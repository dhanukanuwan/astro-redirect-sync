import { describe, expect, test } from 'vitest';
import { compileRules } from '../../packages/astro-redirect-sync/src/matcher/index.ts';
import {
	BODY,
	ERRORS,
	SYNC_PATH,
	answerProblems,
	notifyContract,
	notifyExample,
	notifyProblems,
	notifyRequest,
} from '../lib/notify.mjs';
import { payloadExample } from '../lib/payload.mjs';
import { signingVectors } from '../lib/signing.mjs';

const VERSION = 'a'.repeat(64);
const ok = (changes = {}) => ({
	status: 200,
	body: { version: VERSION, count: 3, changed: true, uncompilable: [], ...changes },
});
const failed = (status, body) => ({ status, body });

describe('notifyRequest', () => {
	test('is the signed POST of the notify vector in signing.json', () => {
		const vector = signingVectors().sign.find((entry) => entry.name === 'notify from WordPress to the frontend');
		const request = notifyRequest('https://www.example.com');
		expect(request).toEqual({
			method: 'POST',
			url: 'https://www.example.com/_wpdoctor/redirect-sync',
			path: SYNC_PATH,
			headers: {
				'Content-Type': 'application/json',
				'X-WPDoctor-Timestamp': vector.timestamp,
				'X-WPDoctor-Signature': vector.signature,
			},
			body: '{"event":"redirects.changed"}',
		});
		expect(vector.body).toBe(BODY);
	});

	test("signs a frontend's own path in front of the sync path, as openssl computes it", () => {
		// printf '%s' '1798761600.POST./shop/_wpdoctor/redirect-sync.{"event":"redirects.changed"}' \
		//   | openssl dgst -sha256 -hmac 'contract-test-secret-0123456789abcdef' -hex
		const request = notifyRequest('https://example.com/shop');
		expect(request.url).toBe('https://example.com/shop/_wpdoctor/redirect-sync');
		expect(request.path).toBe('/shop/_wpdoctor/redirect-sync');
		expect(request.headers['X-WPDoctor-Signature']).toBe(
			'sha256=1b55244da11c8cea1d83b6509f763a7f1f9df29ed3f36cb0ce9ab5a0f4d64b77',
		);
	});
});

describe('answerProblems', () => {
	test('none for valid answers', () => {
		expect(answerProblems(ok())).toEqual([]);
		expect(answerProblems(ok({ count: 0, changed: false, uncompilable: [2, 7, 40] }))).toEqual([]);
		expect(answerProblems(failed(401, { error: 'signature', signature: 'expired', message: 'Old.' }))).toEqual([]);
		expect(answerProblems(failed(503, { error: 'no-secret', message: 'None.' }))).toEqual([]);
		expect(answerProblems(failed(502, { error: 'wordpress', message: 'Down.' }))).toEqual([]);
		expect(answerProblems(failed(502, { error: 'storage', message: 'Full.' }))).toEqual([]);
	});

	test('the body must be an object', () => {
		expect(answerProblems(failed(200, null))).toEqual(['the body is not an object']);
		expect(answerProblems(failed(200, []))).toEqual(['the body is not an object']);
		expect(answerProblems(failed(502, 'Bad gateway'))).toEqual(['the body is not an object']);
	});

	test('a 200 answer has exactly its four fields, each of the right kind', () => {
		expect(answerProblems(ok({ extra: 1 }))[0]).toMatch(/fields are .*extra/);
		const { body } = ok();
		delete body.changed;
		expect(answerProblems({ status: 200, body })[0]).toMatch(/expected changed, count, uncompilable, version/);
		expect(answerProblems(ok({ version: 'A'.repeat(64) }))).toEqual([expect.stringMatching(/^version/)]);
		expect(answerProblems(ok({ version: 5 }))).toEqual([expect.stringMatching(/^version/)]);
		expect(answerProblems(ok({ count: -1 }))).toEqual([expect.stringMatching(/^count/)]);
		expect(answerProblems(ok({ count: 1.5 }))).toEqual([expect.stringMatching(/^count/)]);
		expect(answerProblems(ok({ changed: 'yes' }))).toEqual([expect.stringMatching(/^changed/)]);
	});

	test('uncompilable is rule IDs in ascending order, without repeats', () => {
		for (const ids of [null, [3, 2], [2, 2], [0], ['4'], [1.5]]) {
			expect(answerProblems(ok({ uncompilable: ids }))).toEqual([expect.stringMatching(/^uncompilable/)]);
		}
	});

	test('an error is one of the four codes, with its own status and fields', () => {
		expect(answerProblems(failed(500, { error: 'crashed', message: 'x' }))).toEqual([
			'error "crashed" is not one of signature, no-secret, wordpress, storage',
		]);
		expect(answerProblems(failed(500, { message: 'x' }))[0]).toMatch(/^error undefined/);
		expect(answerProblems(failed(500, { error: 'wordpress', message: 'x' }))).toEqual([
			'error wordpress comes with status 502, not 500',
		]);
		expect(answerProblems(failed(502, { error: 'storage', message: 'x', detail: 1 }))[0]).toMatch(
			/fields are error, message, detail/,
		);
		expect(answerProblems(failed(401, { error: 'signature', message: 'x' }))).toEqual([
			"a signature answer's fields are error, message; expected error, signature, message",
			'signature undefined is not a failed result from signing.json',
		]);
	});

	test('a signature answer names a failed result, and every error has a message', () => {
		for (const result of ['valid', 'wrong']) {
			expect(answerProblems(failed(401, { error: 'signature', signature: result, message: 'x' }))).toEqual([
				`signature "${result}" is not a failed result from signing.json`,
			]);
		}
		expect(answerProblems(failed(503, { error: 'no-secret', message: '' }))).toEqual([
			'message is not a non-empty string',
		]);
		expect(answerProblems(failed(503, { error: 'no-secret', message: 7 }))).toEqual([
			'message is not a non-empty string',
		]);
	});
});

describe('the example', () => {
	test('is signed right, has every answer, and fits payload.json', () => {
		expect(notifyProblems(notifyExample())).toEqual([]);
		const { answers } = notifyExample();
		expect(answers.map((answer) => answer.name)).toEqual([
			'synced',
			'unchanged',
			'expired',
			'future',
			'bad-signature',
			'malformed',
			'no-secret',
			'wordpress',
			'storage',
		]);
		expect(new Set(answers.map((answer) => answer.status))).toEqual(new Set([200, ...Object.values(ERRORS)]));
	});

	test("lists as uncompilable exactly what the matcher can't compile in payload.json", () => {
		const { payload } = payloadExample();
		const warned = [];
		const { uncompilable } = compileRules(payload.rules, { onWarning: (_message, id) => warned.push(id) });
		expect(uncompilable).toEqual([13]);
		expect(warned).toEqual([13]);
		for (const answer of notifyExample().answers.filter((entry) => entry.status === 200)) {
			expect(answer.body.uncompilable).toEqual(uncompilable);
		}
	});

	test('a request changed or signed wrong is a problem', () => {
		const example = notifyExample();
		const [first, second] = example.requests;
		const tampered = { ...first, path: '/other' };
		expect(notifyProblems({ ...example, requests: [tampered, second] })).toEqual([
			'request "a frontend at the root of its host" is not the notify for https://www.example.com',
			'request "a frontend at the root of its host" is bad-signature, not valid',
		]);
		const unsigned = { ...second, headers: { 'Content-Type': 'application/json' } };
		expect(notifyProblems({ ...example, requests: [first, unsigned] })).toEqual([
			'request "a frontend below a path: the path is signed too" is not the notify for https://example.com/shop',
			'request "a frontend below a path: the path is signed too" is malformed, not valid',
		]);
	});

	test('200 answers must be those for payload.json, and every answer must be there once', () => {
		const example = notifyExample();
		const [synced, unchanged, ...rest] = example.answers;
		const other = { ...synced, body: { ...synced.body, count: 1 } };
		const plain = { ...unchanged, body: { ...unchanged.body, uncompilable: [1] } };
		expect(notifyProblems({ ...example, answers: [other, plain, ...rest] })).toEqual([
			`answer "synced" is not for payload.json's version and rule count`,
			`answer "unchanged" lists an uncompilable ID that isn't a regex rule in payload.json`,
		]);
		expect(notifyProblems({ ...example, answers: [synced, synced, ...rest] })).toEqual([
			'no answer named "unchanged"',
			'two answers have the same name',
		]);
		const broken = { ...rest[0], status: 403 };
		expect(notifyProblems({ ...example, answers: [synced, unchanged, broken, ...rest.slice(1)] })).toEqual([
			'answer "expired": error signature comes with status 401, not 403',
		]);
	});

	test('notify.json is the example, one request and one answer per line', () => {
		const text = notifyContract();
		expect(JSON.parse(text)).toEqual(notifyExample());
		const { requests, answers } = notifyExample();
		const lines = text.split('\n');
		for (const list of [requests, answers]) {
			for (const entry of list) {
				expect(lines).toContain(`    ${JSON.stringify(entry)}${entry === list.at(-1) ? '' : ','}`);
			}
		}
		expect(text.endsWith('}\n')).toBe(true);
	});
});
