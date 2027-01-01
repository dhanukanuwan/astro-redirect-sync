import { describe, expect, test } from 'vitest';
import { compileRules } from '../../packages/astro-redirect-sync/src/matcher/index.ts';
import { unreachableRules } from '../../packages/astro-redirect-sync/src/runtime/trailing-slash.ts';
import {
	ACCEPTED,
	ERRORS,
	EXAMPLE_ID,
	REPORT_ROUTE,
	REPORT_WAIT,
	SYNC_PATH,
	SYNC_PATH_MAX,
	answerProblems,
	notifyBody,
	notifyContract,
	notifyExample,
	notifyProblems,
	notifyRequest,
	reportProblems,
	reportRequest,
	syncPathProblem,
} from '../lib/notify.mjs';
import { payloadExample } from '../lib/payload.mjs';

const VERSION = 'a'.repeat(64);
const ID = 'b'.repeat(32);
const result = (changes = {}) => ({
	id: ID,
	version: VERSION,
	count: 3,
	changed: true,
	uncompilable: [],
	trailingSlash: { setting: 'ignore', unreachable: [] },
	...changes,
});
const failed = (status, body) => ({ status, body });

describe('notifyRequest', () => {
	test('is the signed POST of the event and the ID, as openssl computes it', () => {
		// printf '%s' '1798761600.POST./_wpdoctor/redirect-sync.{"event":"redirects.changed","id":"5f0c2a9e4b7d4c1e8a3f6b2d9e0c7a14"}' \
		//   | openssl dgst -sha256 -hmac 'contract-test-secret-0123456789abcdef' -hex
		expect(notifyRequest('https://www.example.com')).toEqual({
			method: 'POST',
			url: 'https://www.example.com/_wpdoctor/redirect-sync',
			path: SYNC_PATH,
			headers: {
				'Content-Type': 'application/json',
				'X-WPDoctor-Timestamp': '1798761600',
				'X-WPDoctor-Signature': 'sha256=d9d812dd7188cb1e6b0e699be81646488a2b4f3188a84bb50cd13c98c6921169',
			},
			body: '{"event":"redirects.changed","id":"5f0c2a9e4b7d4c1e8a3f6b2d9e0c7a14"}',
		});
		expect(notifyBody()).toBe(`{"event":"redirects.changed","id":"${EXAMPLE_ID}"}`);
		expect(notifyRequest('https://www.example.com', undefined, undefined, undefined, ID).body).toBe(notifyBody(ID));
	});

	test("signs a frontend's own path in front of the sync path, as openssl computes it", () => {
		// printf '%s' '1798761600.POST./shop/_wpdoctor/redirect-sync.{"event":"redirects.changed","id":"5f0c2a9e4b7d4c1e8a3f6b2d9e0c7a14"}' \
		//   | openssl dgst -sha256 -hmac 'contract-test-secret-0123456789abcdef' -hex
		const request = notifyRequest('https://example.com/shop');
		expect(request.url).toBe('https://example.com/shop/_wpdoctor/redirect-sync');
		expect(request.path).toBe('/shop/_wpdoctor/redirect-sync');
		expect(request.headers['X-WPDoctor-Signature']).toBe(
			'sha256=cbe0ee1b70ec6d9048d87ef26a0a825e4932608eb87027e5e42e4aa73604cab5',
		);
	});

	test("sends to a sync path of its own, after the frontend's path, as openssl computes it", () => {
		// printf '%s' '1798761600.POST./shop/hooks/redirect-sync.{"event":"redirects.changed","id":"5f0c2a9e4b7d4c1e8a3f6b2d9e0c7a14"}' \
		//   | openssl dgst -sha256 -hmac 'contract-test-secret-0123456789abcdef' -hex
		const request = notifyRequest('https://example.com/shop', undefined, undefined, '/hooks/redirect-sync');
		expect(request.url).toBe('https://example.com/shop/hooks/redirect-sync');
		expect(request.path).toBe('/shop/hooks/redirect-sync');
		expect(request.headers['X-WPDoctor-Signature']).toBe(
			'sha256=b5061d54291d2a3cdb1b66d17ea8a52f4905a2e5cefb34ab1bd709e4b22fd349',
		);
		expect(notifyRequest('https://www.example.com', undefined, undefined, '/sync').url).toBe(
			'https://www.example.com/sync',
		);
	});
});

describe('reportRequest', () => {
	test("is the signed POST of the report to WordPress's REST API, as openssl computes it", () => {
		// printf '%s' '1798761600.POST./wp-json/wpdoctor/v1/redirects/report.{"id":"5f0c2a9e4b7d4c1e8a3f6b2d9e0c7a14","error":"storage","message":"The rules could not be written to storage."}' \
		//   | openssl dgst -sha256 -hmac 'contract-test-secret-0123456789abcdef' -hex
		const body = { id: EXAMPLE_ID, error: 'storage', message: 'The rules could not be written to storage.' };
		expect(reportRequest(body)).toEqual({
			method: 'POST',
			url: 'https://cms.example.com/wp-json/wpdoctor/v1/redirects/report',
			path: '/wp-json/wpdoctor/v1/redirects/report',
			headers: {
				'Content-Type': 'application/json',
				'X-WPDoctor-Timestamp': '1798761600',
				'X-WPDoctor-Signature': 'sha256=73340b1d0974138118375a784c8a9ae6ba3c83c8733106ec2a9b5a6197293ded',
			},
			body: JSON.stringify(body),
		});
	});

	test('a WordPress below a path signs that path too', () => {
		expect(reportRequest({ id: ID }, 'https://example.com/cms').path).toBe(`/cms/wp-json/${REPORT_ROUTE}`);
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
		expect(answerProblems({ status: ACCEPTED, body: { id: EXAMPLE_ID } })).toEqual([]);
		expect(answerProblems({ status: ACCEPTED, body: { id: ID } }, ID)).toEqual([]);
		expect(answerProblems(failed(401, { error: 'signature', signature: 'expired', message: 'Old.' }))).toEqual([]);
		expect(answerProblems(failed(503, { error: 'no-secret', message: 'None.' }))).toEqual([]);
		expect(answerProblems(failed(502, { error: 'wordpress', message: 'No address.' }))).toEqual([]);
		expect(answerProblems(failed(400, { error: 'request', message: 'No ID.' }))).toEqual([]);
	});

	test('the body must be an object', () => {
		expect(answerProblems(failed(202, null))).toEqual(['the body is not an object']);
		expect(answerProblems(failed(202, []))).toEqual(['the body is not an object']);
		expect(answerProblems(failed(502, 'Bad gateway'))).toEqual(['the body is not an object']);
	});

	test("a 202 answer is exactly the notify's ID", () => {
		expect(answerProblems({ status: ACCEPTED, body: { id: ID } })).toEqual([
			`a 202 answer's id "${ID}" is not the notify's, ${EXAMPLE_ID}`,
		]);
		expect(answerProblems({ status: ACCEPTED, body: { id: EXAMPLE_ID, count: 1 } })).toEqual([
			"a 202 answer's fields are id, count; expected id",
		]);
		expect(answerProblems({ status: ACCEPTED, body: {} })).toEqual(["a 202 answer's fields are ; expected id"]);
	});

	test('the result of a sync is no answer any more', () => {
		expect(answerProblems(failed(200, result()))[0]).toMatch(/^error undefined is not one of/);
		expect(answerProblems(failed(502, { error: 'storage', message: 'Full.' }))).toEqual([
			'error "storage" is not one of request, signature, no-secret, wordpress',
		]);
	});

	test('an error is one of the four codes, with its own status and fields', () => {
		expect(answerProblems(failed(500, { error: 'crashed', message: 'x' }))).toEqual([
			'error "crashed" is not one of request, signature, no-secret, wordpress',
		]);
		expect(answerProblems(failed(500, { message: 'x' }))[0]).toMatch(/^error undefined/);
		expect(answerProblems(failed(500, { error: 'wordpress', message: 'x' }))).toEqual([
			'error wordpress comes with status 502, not 500',
		]);
		expect(answerProblems(failed(400, { error: 'request', message: 'x', detail: 1 }))[0]).toMatch(
			/fields are error, message, detail/,
		);
		expect(answerProblems(failed(401, { error: 'signature', message: 'x' }))).toEqual([
			"a signature answer's fields are error, message; expected error, signature, message",
			'signature undefined is not a failed result from signing.json',
		]);
	});

	test('a signature answer names a failed result, and every error has a message', () => {
		for (const entry of ['valid', 'wrong']) {
			expect(answerProblems(failed(401, { error: 'signature', signature: entry, message: 'x' }))).toEqual([
				`signature "${entry}" is not a failed result from signing.json`,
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

describe('reportProblems', () => {
	test('none for valid reports', () => {
		expect(reportProblems(result())).toEqual([]);
		expect(reportProblems(result({ count: 0, changed: false, uncompilable: [2, 7, 40] }))).toEqual([]);
		for (const setting of ['always', 'never', 'ignore']) {
			expect(reportProblems(result({ trailingSlash: { setting, unreachable: [1, 9] } }))).toEqual([]);
		}
		expect(reportProblems({ id: ID, error: 'wordpress', message: 'Down.' })).toEqual([]);
		expect(reportProblems({ id: ID, error: 'storage', message: 'Full.' })).toEqual([]);
	});

	test('the body must be an object with an ID of 32 lowercase hex digits', () => {
		expect(reportProblems(null)).toEqual(['the body is not an object']);
		expect(reportProblems([])).toEqual(['the body is not an object']);
		for (const id of [undefined, 'B'.repeat(32), 'b'.repeat(31), 7]) {
			expect(reportProblems(result({ id }))).toEqual([`id ${JSON.stringify(id)} is not 32 lowercase hex digits`]);
		}
	});

	test('a result has exactly its five fields and the ID, each of the right kind', () => {
		expect(reportProblems(result({ extra: 1 }))[0]).toMatch(/fields are .*extra/);
		const body = result();
		delete body.changed;
		expect(reportProblems(body)[0]).toMatch(/expected changed, count, trailingSlash, uncompilable, version/);
		expect(reportProblems(result({ version: 'A'.repeat(64) }))).toEqual([expect.stringMatching(/^version/)]);
		expect(reportProblems(result({ version: 5 }))).toEqual([expect.stringMatching(/^version/)]);
		expect(reportProblems(result({ count: -1 }))).toEqual([expect.stringMatching(/^count/)]);
		expect(reportProblems(result({ count: 1.5 }))).toEqual([expect.stringMatching(/^count/)]);
		expect(reportProblems(result({ changed: 'yes' }))).toEqual([expect.stringMatching(/^changed/)]);
	});

	test('uncompilable is rule IDs in ascending order, without repeats', () => {
		for (const ids of [null, [3, 2], [2, 2], [0], ['4'], [1.5]]) {
			expect(reportProblems(result({ uncompilable: ids }))).toEqual([expect.stringMatching(/^uncompilable/)]);
		}
	});

	test('trailingSlash is a setting of the three, and rule IDs in ascending order, without repeats', () => {
		for (const value of [null, [], 'always', { setting: 'always' }, { setting: 'always', unreachable: [], extra: 1 }]) {
			expect(reportProblems(result({ trailingSlash: value }))).toEqual([
				'trailingSlash is not an object of setting and unreachable',
			]);
		}
		for (const setting of ['Always', '', null, true]) {
			expect(reportProblems(result({ trailingSlash: { setting, unreachable: [] } }))).toEqual([
				expect.stringMatching(/^trailingSlash\.setting .* is not one of always, never, ignore$/),
			]);
		}
		for (const ids of [null, [3, 2], [2, 2], [0], ['4'], [1.5]]) {
			expect(reportProblems(result({ trailingSlash: { setting: 'never', unreachable: ids } }))).toEqual([
				expect.stringMatching(/^trailingSlash\.unreachable/),
			]);
		}
	});

	test('a failure is wordpress or storage, with its message and the ID only', () => {
		expect(reportProblems({ id: ID, error: 'signature', message: 'x' })).toEqual([
			'error "signature" is not one of wordpress, storage',
		]);
		expect(reportProblems({ id: ID, error: 'storage', message: 'x', status: 502 })).toEqual([
			"a failed report's fields are id, error, message, status; expected id, error, message",
		]);
		expect(reportProblems({ id: ID, error: 'wordpress', message: '' })).toEqual(['message is not a non-empty string']);
		expect(reportProblems({ error: 'wordpress', message: 'x' })).toEqual([
			'id undefined is not 32 lowercase hex digits',
			"a failed report's fields are error, message; expected id, error, message",
		]);
	});
});

describe('the example', () => {
	test('is signed right, has every answer and report, and fits payload.json', () => {
		expect(notifyProblems(notifyExample())).toEqual([]);
		const { answers, report } = notifyExample();
		expect(answers.map((answer) => answer.name)).toEqual([
			'accepted',
			'request',
			'expired',
			'future',
			'bad-signature',
			'malformed',
			'no-secret',
			'wordpress',
		]);
		expect(new Set(answers.map((answer) => answer.status))).toEqual(new Set([ACCEPTED, ...Object.values(ERRORS)]));
		expect(report.route).toBe(REPORT_ROUTE);
		expect(report.wait).toBe(REPORT_WAIT);
		expect(report.requests.map((request) => request.name)).toEqual(['synced', 'unchanged', 'wordpress', 'storage']);
		expect(report.answers.map((answer) => [answer.name, answer.status, answer.code ?? null])).toEqual([
			['recorded', 200, null],
			['again', 200, null],
			['stale', 409, 'wpdoctor_report_stale'],
			['invalid', 400, 'wpdoctor_report_invalid'],
			['signature', 401, 'wpdoctor_signature_invalid'],
			['no-secret', 401, 'wpdoctor_no_secret'],
			['unsigned', 401, 'rest_forbidden'],
		]);
	});

	const results = () =>
		notifyExample()
			.report.requests.map((request) => JSON.parse(request.body))
			.filter((body) => !('error' in body));

	test("lists as uncompilable exactly what the matcher can't compile in payload.json", () => {
		const { payload } = payloadExample();
		const warned = [];
		const { uncompilable } = compileRules(payload.rules, { onWarning: (_message, id) => warned.push(id) });
		expect(uncompilable).toEqual([13]);
		expect(warned).toEqual([13]);
		expect(results()).toHaveLength(2);
		for (const body of results()) {
			expect(body.uncompilable).toEqual(uncompilable);
		}
	});

	test('lists as unreachable exactly what trailingSlash keeps from firing in payload.json', () => {
		const { payload } = payloadExample();
		expect(unreachableRules(payload.rules, 'always')).toEqual([2]);
		for (const body of results()) {
			const { setting, unreachable } = body.trailingSlash;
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
		expect(notifyProblems({ ...example, id: 'x' })[0]).toBe(
			'the event is not redirects.changed, or the ID is not 32 lowercase hex digits',
		);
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

	test('every answer must be there once, and valid', () => {
		const example = notifyExample();
		const [accepted, ...rest] = example.answers;
		expect(notifyProblems({ ...example, answers: rest })).toEqual(['no answer named "accepted"']);
		expect(notifyProblems({ ...example, answers: [accepted, accepted, ...rest] })).toEqual([
			'two answers have the same name',
		]);
		const broken = { ...rest[1], status: 403 };
		expect(notifyProblems({ ...example, answers: [accepted, rest[0], broken, ...rest.slice(2)] })).toEqual([
			'answer "expired": error signature comes with status 401, not 403',
		]);
		const other = { ...accepted, body: { id: ID } };
		expect(notifyProblems({ ...example, answers: [other, ...rest] })).toEqual([
			`answer "accepted": a 202 answer's id "${ID}" is not the notify's, ${EXAMPLE_ID}`,
		]);
	});

	test('reports must be signed, valid, for the notify and payload.json, and every kind there once', () => {
		const example = notifyExample();
		const { report } = example;
		const [synced, unchanged, ...failures] = report.requests;
		const withBody = (request, body) => ({ ...request, ...reportRequest(body) });
		const other = withBody(synced, { ...JSON.parse(synced.body), count: 1 });
		const plain = withBody(unchanged, { ...JSON.parse(unchanged.body), uncompilable: [1] });
		expect(notifyProblems({ ...example, report: { ...report, requests: [other, plain, ...failures] } })).toEqual([
			`report "synced" is not for payload.json's version and rule count`,
			`report "unchanged" lists an uncompilable ID that isn't a regex rule in payload.json`,
		]);
		const elsewhere = withBody(synced, { ...JSON.parse(synced.body), id: ID });
		expect(
			notifyProblems({ ...example, report: { ...report, requests: [elsewhere, unchanged, ...failures] } }),
		).toEqual([`report "synced" is not for the example's notify`]);
		const tampered = { ...synced, body: synced.body.replace('"changed":true', '"changed":false') };
		expect(notifyProblems({ ...example, report: { ...report, requests: [tampered, unchanged, ...failures] } })).toEqual(
			['report "synced" is not the report to https://cms.example.com', 'report "synced" is bad-signature, not valid'],
		);
		expect(notifyProblems({ ...example, report: { ...report, requests: [synced, synced, ...failures] } })).toEqual([
			'no report named "unchanged"',
			'two reports, or two answers to a report, have the same name',
		]);
		expect(notifyProblems({ ...example, report: { ...report, answers: report.answers.slice(1) } })).toEqual([
			'no answer to a report named "recorded"',
		]);
		expect(notifyProblems({ ...example, report: { ...report, wait: 30 } })).toEqual([
			`the report route is not ${REPORT_ROUTE}, or its wait is not ${REPORT_WAIT}`,
		]);
	});

	test('notify.json is the example, one request, answer and report per line', () => {
		const text = notifyContract();
		expect(JSON.parse(text)).toEqual(notifyExample());
		const { syncPath, requests, answers, report } = notifyExample();
		const lines = text.split('\n');
		const lists = [
			['      ', syncPath.valid],
			['      ', syncPath.invalid],
			['    ', requests],
			['    ', answers],
			['      ', report.requests],
			['      ', report.answers],
		];
		for (const [indent, list] of lists) {
			for (const entry of list) {
				expect(lines).toContain(`${indent}${JSON.stringify(entry)}${entry === list.at(-1) ? '' : ','}`);
			}
		}
		expect(text.endsWith('}\n')).toBe(true);
	});
});
