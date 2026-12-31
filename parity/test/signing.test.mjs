import { describe, expect, test } from 'vitest';
import { RESULTS, signature, signingContract, signingMessage, signingVectors, verify } from '../lib/signing.mjs';

const SECRET = 'contract-test-secret-0123456789abcdef';
const NOW = 1798761600;

describe('signature', () => {
	test('is HMAC-SHA256 over timestamp.METHOD.path.body, as openssl computes it', () => {
		// printf '%s' '1798761600.POST./_wpdoctor/redirect-sync.{"event":"redirects.changed"}' \
		//   | openssl dgst -sha256 -hmac 'contract-test-secret-0123456789abcdef' -hex
		expect(signature(SECRET, String(NOW), 'POST', '/_wpdoctor/redirect-sync', '{"event":"redirects.changed"}')).toBe(
			'sha256=aad7cc8fba2198bd4c1542d7775acd1d2d1e953e0d649d929f2319bfbf678dec',
		);
		expect(signature(SECRET, String(NOW), 'GET', '/wp-json/wpdoctor/v1/redirects', '')).toBe(
			'sha256=b7842192af00a7f5f2e4730c85c97b944368ab137700ea1b27fa366d5c5e4791',
		);
	});

	test('signs the method in uppercase', () => {
		expect(signingMessage('1', 'get', '/a', '')).toBe('1.GET./a.');
		expect(signature(SECRET, '1', 'get', '/a', '')).toBe(signature(SECRET, '1', 'GET', '/a', ''));
	});

	test('refuses an empty secret', () => {
		expect(() => signature('', '1', 'GET', '/', '')).toThrow('no secret');
	});
});

describe('verify', () => {
	const request = (changes = {}) => {
		const base = { secret: SECRET, now: NOW, method: 'POST', path: '/p', body: 'b', timestamp: String(NOW) };
		const signed = { ...base, ...changes.signed };
		return {
			...base,
			signature: signature(signed.secret, signed.timestamp, signed.method, signed.path, signed.body),
			timestamp: signed.timestamp,
			...changes.sent,
		};
	};

	test('accepts a request signed inside the window, on either side of now', () => {
		expect(verify(request())).toBe('valid');
		expect(verify(request({ signed: { timestamp: String(NOW - 300) } }))).toBe('valid');
		expect(verify(request({ signed: { timestamp: String(NOW + 300) } }))).toBe('valid');
	});

	test('tells an old or early timestamp apart from a bad signature', () => {
		expect(verify(request({ signed: { timestamp: String(NOW - 301) } }))).toBe('expired');
		expect(verify(request({ signed: { timestamp: String(NOW + 301) } }))).toBe('future');
		expect(verify(request({ sent: { body: 'c' } }))).toBe('bad-signature');
		expect(verify(request({ signed: { secret: 'x'.repeat(32), timestamp: '5' } }))).toBe('bad-signature');
	});

	test('calls missing and malformed headers malformed', () => {
		expect(verify(request({ sent: { timestamp: null } }))).toBe('malformed');
		expect(verify(request({ sent: { signature: null } }))).toBe('malformed');
		expect(verify(request({ sent: { timestamp: '1e9' } }))).toBe('malformed');
		expect(verify(request({ sent: { signature: 'sha256=' + 'A'.repeat(64) } }))).toBe('malformed');
	});
});

describe('signingVectors', () => {
	const { sign, verify: received } = signingVectors();

	test('sign vectors carry the message and a signature that differ where the input does', () => {
		expect(sign.length).toBeGreaterThan(5);
		for (const vector of sign) {
			expect(vector.message).toBe(signingMessage(vector.timestamp, vector.method, vector.path, vector.body));
			expect(vector.signature).toMatch(/^sha256=[0-9a-f]{64}$/);
			expect(vector.secret.length).toBeGreaterThanOrEqual(32);
		}
		expect(new Set(sign.map((vector) => vector.name)).size).toBe(sign.length);
		// Only the lowercase method repeats another request's signature.
		expect(new Set(sign.map((vector) => vector.signature)).size).toBe(sign.length - 1);
	});

	// Written out by hand, so a bug in the reference can't move a result unnoticed.
	const expected = {
		'signed now': 'valid',
		'signed 300 seconds ago: still inside the window': 'valid',
		'signed 301 seconds ago': 'expired',
		'signed 300 seconds ahead: still inside the window': 'valid',
		'signed 301 seconds ahead': 'future',
		'a day old': 'expired',
		'the method arrives in lowercase': 'valid',
		'body changed': 'bad-signature',
		'path changed': 'bad-signature',
		'query string added': 'bad-signature',
		'a signed GET replayed as a POST': 'bad-signature',
		'timestamp header changed after signing': 'bad-signature',
		'signed with another secret': 'bad-signature',
		'signed with another secret, a day ago: the signature is checked before the time': 'bad-signature',
		'no timestamp header': 'malformed',
		'no signature header': 'malformed',
		'empty timestamp': 'malformed',
		'timestamp with a fraction': 'malformed',
		'negative timestamp': 'malformed',
		'timestamp with a trailing newline': 'malformed',
		'timestamp in milliseconds is not malformed, but far in the future': 'future',
		'signature without its sha256= prefix': 'malformed',
		'signature in uppercase hex': 'malformed',
		'signature one character short': 'malformed',
		'signature with a trailing newline': 'malformed',
		'another algorithm named': 'malformed',
	};

	test('verify vectors give the results written out here, and cover every result', () => {
		expect(Object.fromEntries(received.map((vector) => [vector.name, vector.result]))).toEqual(expected);
		expect(new Set(received.map((vector) => vector.result))).toEqual(new Set(RESULTS));
	});
});

describe('signingContract', () => {
	test('is the vectors as JSON, one vector per line', () => {
		const text = signingContract();
		const data = JSON.parse(text);
		expect(data).toMatchObject({
			algorithm: 'HMAC-SHA256',
			headers: { timestamp: 'X-WPDoctor-Timestamp', signature: 'X-WPDoctor-Signature' },
			window: 300,
			results: RESULTS,
		});
		expect({ sign: data.sign, verify: data.verify }).toEqual(signingVectors());
		expect(text.split('\n')).toContain(`    ${JSON.stringify(data.verify[0])},`);
		expect(text.endsWith('}\n')).toBe(true);
	});
});
