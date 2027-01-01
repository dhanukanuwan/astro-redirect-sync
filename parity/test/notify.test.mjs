import { describe, expect, test } from 'vitest';
import { compileRules } from '../../packages/astro-redirect-sync/src/matcher/index.ts';
import { unreachableRules } from '../../packages/astro-redirect-sync/src/runtime/trailing-slash.ts';
import {
	BODY,
	ERRORS,
	SYNC_PATH,
	SYNC_PATH_MAX,
	answerProblems,
	notifyContract,
	notifyExample,
	notifyProblems,
	notifyRequest,
	syncPathProblem,
} from '../lib/notify.mjs';
import { payloadExample } from '../lib/payload.mjs';
import { signingVectors } from '../lib/signing.mjs';

const VERSION = 'a'.repeat(64);
const ok = (changes = {}) => ({
	status: 200,
	body: {
		version: VERSION,
		count: 3,
		changed: true,
		uncompilable: [],
		trailingSlash: { setting: 'ignore', unreachable: [] },
		...changes,
	},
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

	test("sends to a sync path of its own, after the frontend's path, as openssl computes it", () => {
		// printf '%s' '1798761600.POST./shop/hooks/redirect-sync.{"event":"redirects.changed"}' \
		//   | openssl dgst -sha256 -hmac 'contract-test-secret-0123456789abcdef' -hex
		const request = notifyRequest('https://example.com/shop', undefined, undefined, '/hooks/redirect-sync');
		expect(request.url).toBe('https://example.com/shop/hooks/redirect-sync');
		expect(request.path).toBe('/shop/hooks/redirect-sync');
		expect(request.headers['X-WPDoctor-Signature']).toBe(
			'sha256=7b9016d36ad802b18d06f9de456458e34cb4f7ef2b6899941b8f8161031764dc',
		);
		expect(notifyRequest('https://www.example.com', undefined, undefined, '/sync').url).toBe(
			'https://www.example.com/sync',
		);
	});
});

describe('syncPathProblem', () => {
	test('none for the default and the valid examples', () => {
		expect(syncPathProblem(SYNC_PATH)).toBeNull();
		for (const { path } of notifyExample().syncPath.valid) {
			expect(syncPathProblem(path)).toBeNull();
		}
	});

	test('names what is wrong', () => {
		expect(syncPathProblem(undefined)).toBe('is not a string');
		expect(syncPathProblem(7)).toBe('is not a string');
		expect(syncPathProblem('')).toBe('does not start with /');
		expect(syncPathProblem('sync')).toBe('does not start with /');
		expect(syncPathProblem('/')).toBe('ends with /');
		expect(syncPathProblem('/sync/')).toBe('ends with /');
		expect(syncPathProblem('/a//b')).toBe('has an empty segment');
		expect(syncPathProblem('/a/./b')).toBe('has a . segment');
		expect(syncPathProblem('/..')).toBe('has a .. segment');
		expect(syncPathProblem('/a/b%2Fc')).toBe(
			'has a segment with a character other than A-Z, a-z, 0-9, ".", "_", "~" and "-": b%2Fc',
		);
		expect(syncPathProblem(`/${'a'.repeat(SYNC_PATH_MAX)}`)).toBe(`is longer than ${SYNC_PATH_MAX} characters`);
	});

	test('every invalid example is invalid', () => {
		for (const { path } of notifyExample().syncPath.invalid) {
			expect(syncPathProblem(path)).not.toBeNull();
		}
	});
});

describe('answerProblems', () => {
	test('none for valid answers', () => {
		expect(answerProblems(ok())).toEqual([]);
		expect(answerProblems(ok({ count: 0, changed: false, uncompilable: [2, 7, 40] }))).toEqual([]);
		for (const setting of ['always', 'never', 'ignore']) {
			expect(answerProblems(ok({ trailingSlash: { setting, unreachable: [1, 9] } }))).toEqual([]);
		}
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

	test('a 200 answer has exactly its five fields, each of the right kind', () => {
		expect(answerProblems(ok({ extra: 1 }))[0]).toMatch(/fields are .*extra/);
		const { body } = ok();
		delete body.changed;
		expect(answerProblems({ status: 200, body })[0]).toMatch(
			/expected changed, count, trailingSlash, uncompilable, version/,
		);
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

	test('trailingSlash is a setting of the three, and rule IDs in ascending order, without repeats', () => {
		for (const value of [null, [], 'always', { setting: 'always' }, { setting: 'always', unreachable: [], extra: 1 }]) {
			expect(answerProblems(ok({ trailingSlash: value }))).toEqual([
				'trailingSlash is not an object of setting and unreachable',
			]);
		}
		for (const setting of ['Always', '', null, true]) {
			expect(answerProblems(ok({ trailingSlash: { setting, unreachable: [] } }))).toEqual([
				expect.stringMatching(/^trailingSlash\.setting .* is not one of always, never, ignore$/),
			]);
		}
		for (const ids of [null, [3, 2], [2, 2], [0], ['4'], [1.5]]) {
			expect(answerProblems(ok({ trailingSlash: { setting: 'never', unreachable: ids } }))).toEqual([
				expect.stringMatching(/^trailingSlash\.unreachable/),
			]);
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

	test('lists as unreachable exactly what trailingSlash keeps from firing in payload.json', () => {
		const { payload } = payloadExample();
		expect(unreachableRules(payload.rules, 'always')).toEqual([2]);
		for (const answer of notifyExample().answers.filter((entry) => entry.status === 200)) {
			const { setting, unreachable } = answer.body.trailingSlash;
			expect(unreachable).toEqual(unreachableRules(payload.rules, setting));
		}
	});

	test('a request changed or signed wrong is a problem', () => {
		const example = notifyExample();
		const [first, second] = example.requests;
		const tampered = { ...first, path: '/other' };
		expect(notifyProblems({ ...example, requests: [tampered, second] })).toEqual([
			'request "a frontend at the root of its host" is not the notify for https://www.example.com at /_wpdoctor/redirect-sync',
			'request "a frontend at the root of its host" is bad-signature, not valid',
		]);
		const unsigned = { ...second, headers: { 'Content-Type': 'application/json' } };
		expect(notifyProblems({ ...example, requests: [first, unsigned] })).toEqual([
			'request "a frontend below a path: the path is signed too" is not the notify for https://example.com/shop at /_wpdoctor/redirect-sync',
			'request "a frontend below a path: the path is signed too" is malformed, not valid',
		]);
		const third = example.requests[2];
		const moved = { ...third, syncPath: '/hooks/redirect-sync/' };
		expect(notifyProblems({ ...example, requests: [moved] })).toEqual([
			`request "${third.name}" has an invalid sync path`,
			`request "${third.name}" is not the notify for https://example.com/shop at /hooks/redirect-sync/`,
		]);
	});

	test('the sync path examples must be what they say', () => {
		const example = notifyExample();
		const { syncPath } = example;
		expect(syncPath.default).toBe(SYNC_PATH);
		expect(syncPath.max).toBe(SYNC_PATH_MAX);
		expect(example.requests.map((request) => request.syncPath)).toEqual([SYNC_PATH, SYNC_PATH, '/hooks/redirect-sync']);
		const wrong = {
			default: '/sync',
			max: 100,
			valid: [...syncPath.valid, { path: '/a/', why: 'wrong' }],
			invalid: [...syncPath.invalid, { path: '/a', why: 'wrong' }],
		};
		expect(notifyProblems({ ...example, syncPath: wrong })).toEqual([
			'the default sync path "/sync" is not /_wpdoctor/redirect-sync, or its longest is not 200',
			'valid sync path "/a/" (wrong) ends with /',
			'invalid sync path "/a" (wrong) is valid',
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
		const missing = {
			...unchanged,
			body: { ...unchanged.body, trailingSlash: { setting: 'always', unreachable: [99] } },
		};
		expect(notifyProblems({ ...example, answers: [synced, missing, ...rest] })).toEqual([
			`answer "unchanged" lists an unreachable ID that isn't a rule in payload.json`,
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
		const { syncPath, requests, answers } = notifyExample();
		const lines = text.split('\n');
		const lists = [
			['      ', syncPath.valid],
			['      ', syncPath.invalid],
			['    ', requests],
			['    ', answers],
		];
		for (const [indent, list] of lists) {
			for (const entry of list) {
				expect(lines).toContain(`${indent}${JSON.stringify(entry)}${entry === list.at(-1) ? '' : ','}`);
			}
		}
		expect(text.endsWith('}\n')).toBe(true);
	});
});
