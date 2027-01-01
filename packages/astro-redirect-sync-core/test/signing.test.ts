import { afterEach, describe, expect, test, vi } from 'vitest';
import vectors from '../../../contract/signing.json' with { type: 'json' };
import {
	MIN_SECRET_LENGTH,
	SIGNATURE_HEADER,
	SIGNATURE_WINDOW,
	TIMESTAMP_HEADER,
	isUsableSecret,
	sign,
	signature,
	signingMessage,
	verify,
	type Verification,
} from '../src/index.js';

const SECRET = 'contract-test-secret-0123456789abcdef';
const NOTIFY = { method: 'POST', path: '/_wpdoctor/redirect-sync', body: '{"event":"redirects.changed"}' };

afterEach(() => {
	vi.useRealTimers();
});

describe('the contract', () => {
	test('names the same headers, window and results', () => {
		expect(vectors.headers).toEqual({ timestamp: TIMESTAMP_HEADER, signature: SIGNATURE_HEADER });
		expect(vectors.window).toBe(SIGNATURE_WINDOW);
		const results: Verification[] = ['valid', 'expired', 'future', 'bad-signature', 'malformed'];
		expect(vectors.results).toEqual(results);
	});

	describe.each(vectors.sign)('sign: $name', (vector) => {
		const request = { method: vector.method, path: vector.path, body: vector.body };

		test('the message', () => {
			expect(signingMessage(vector.timestamp, vector.method, vector.path, vector.body)).toBe(vector.message);
		});

		test('the signature', async () => {
			expect(await signature(vector.secret, vector.timestamp, request)).toBe(vector.signature);
		});

		test('the headers, signed at its time', async () => {
			expect(await sign(vector.secret, request, Number(vector.timestamp))).toEqual({
				[TIMESTAMP_HEADER]: vector.timestamp,
				[SIGNATURE_HEADER]: vector.signature,
			});
		});

		test('the body as bytes signs the same', async () => {
			const bytes = new TextEncoder().encode(vector.body);
			expect(await signature(vector.secret, vector.timestamp, { ...request, body: bytes })).toBe(vector.signature);
		});
	});

	test.each(vectors.verify)('verify: $name', async (vector) => {
		const result = await verify(
			vector.secret,
			{
				method: vector.method,
				path: vector.path,
				body: vector.body,
				timestamp: vector.timestamp,
				signature: vector.signature,
			},
			vector.now,
		);
		expect(result).toBe(vector.result);
	});
});

describe('signing', () => {
	test('a body that is not UTF-8 is signed as its bytes', async () => {
		// printf '1798761600.POST./_wpdoctor/redirect-sync.\377\376{}' |
		//   openssl dgst -sha256 -hmac 'contract-test-secret-0123456789abcdef'
		const body = new Uint8Array([0xff, 0xfe, 0x7b, 0x7d]);
		const headers = await sign(SECRET, { method: 'POST', path: NOTIFY.path, body }, 1798761600);
		expect(headers[SIGNATURE_HEADER]).toBe('sha256=8c8e44dbcb9cd578fec0496f190cbbacaeffa62a1507203351f2edd458b8f7df');
		expect(
			await verify(SECRET, { method: 'POST', path: NOTIFY.path, body, ...timestampAndSignature(headers) }, 1798761600),
		).toBe('valid');
	});

	test('no body is an empty body', async () => {
		const withoutBody = await signature(SECRET, '1798761600', {
			method: 'GET',
			path: '/wp-json/wpdoctor/v1/redirects',
		});
		const withEmptyBody = await signature(SECRET, '1798761600', {
			method: 'GET',
			path: '/wp-json/wpdoctor/v1/redirects',
			body: '',
		});
		expect(withoutBody).toBe(withEmptyBody);
	});

	test('only ASCII letters of the method are uppercased, as PHP does', () => {
		expect(signingMessage('1', 'pAtCh', '/', '')).toBe('1.PATCH./.');
		expect(signingMessage('1', 'getß', '/', '')).toBe('1.GETß./.');
	});

	test('signs at the current time by default', async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2027-01-01T00:00:00.900Z'));
		const headers = await sign(SECRET, NOTIFY);
		expect(headers[TIMESTAMP_HEADER]).toBe('1798761600');
		expect(await verify(SECRET, { ...NOTIFY, ...timestampAndSignature(headers) })).toBe('valid');
	});

	test('a time with a fraction is signed in whole seconds', async () => {
		expect((await sign(SECRET, NOTIFY, 1798761600.9))[TIMESTAMP_HEADER]).toBe('1798761600');
	});

	test.each([Number.NaN, Number.POSITIVE_INFINITY, -1])('refuses to sign at %s', async (now) => {
		await expect(sign(SECRET, NOTIFY, now)).rejects.toThrow(TypeError);
	});

	test('refuses an empty secret', async () => {
		await expect(sign('', NOTIFY)).rejects.toThrow('There is no secret to sign with.');
		await expect(signature('', '1', NOTIFY)).rejects.toThrow(TypeError);
		await expect(verify('', { ...NOTIFY, timestamp: '1', signature: null })).rejects.toThrow(
			'There is no secret to check the signature with.',
		);
	});
});

describe('verifying', () => {
	test('checks against the current time by default', async () => {
		const headers = await sign(SECRET, NOTIFY, 1798761600);
		const request = { ...NOTIFY, ...timestampAndSignature(headers) };
		vi.useFakeTimers();
		vi.setSystemTime((1798761600 + SIGNATURE_WINDOW) * 1000);
		expect(await verify(SECRET, request)).toBe('valid');
		vi.setSystemTime((1798761600 + SIGNATURE_WINDOW + 1) * 1000);
		expect(await verify(SECRET, request)).toBe('expired');
	});

	test('a signature of the right form but the wrong length of hex is malformed, not compared', async () => {
		const headers = await sign(SECRET, NOTIFY, 1798761600);
		const request = { ...NOTIFY, timestamp: headers[TIMESTAMP_HEADER], signature: `${headers[SIGNATURE_HEADER]}0` };
		expect(await verify(SECRET, request, 1798761600)).toBe('malformed');
	});

	test('every character of the signature counts', async () => {
		const headers = await sign(SECRET, NOTIFY, 1798761600);
		const good = headers[SIGNATURE_HEADER];
		for (const index of [7, 30, good.length - 1]) {
			const changed = good.slice(0, index) + (good[index] === '0' ? '1' : '0') + good.slice(index + 1);
			const request = { ...NOTIFY, timestamp: headers[TIMESTAMP_HEADER], signature: changed };
			expect(await verify(SECRET, request, 1798761600)).toBe('bad-signature');
		}
	});
});

describe('secrets', () => {
	test('the shortest usable secret is 32 bytes', () => {
		expect(MIN_SECRET_LENGTH).toBe(32);
		expect(isUsableSecret('a'.repeat(31))).toBe(false);
		expect(isUsableSecret('a'.repeat(32))).toBe(true);
		expect(isUsableSecret('')).toBe(false);
	});

	test('length is counted in UTF-8 bytes, as the plugin counts', () => {
		expect(isUsableSecret('é'.repeat(16))).toBe(true);
		expect(isUsableSecret(`${'é'.repeat(15)}a`)).toBe(false);
	});
});

function timestampAndSignature(headers: Awaited<ReturnType<typeof sign>>): { timestamp: string; signature: string } {
	return { timestamp: headers[TIMESTAMP_HEADER], signature: headers[SIGNATURE_HEADER] };
}
