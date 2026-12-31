// The request signature both sides use, and the shared test vectors in contract/signing.json.
//
// A request is signed with HMAC-SHA256 over `timestamp.METHOD.path.body`, keyed with the shared
// secret, and carries two headers: X-WPDoctor-Timestamp (Unix seconds) and X-WPDoctor-Signature
// (`sha256=` and the lowercase hex HMAC). The receiver checks, in this order:
//
//   1. Both headers are well formed, else `malformed`.
//   2. The signature is the one the secret gives, compared in constant time, else `bad-signature`.
//   3. The timestamp is at most 300 seconds from its own clock, else `expired` (too old) or
//      `future` (too new). Checked after the signature, so a clock-skew result always means the
//      secret is right and only the clocks disagree.
//
// This file is the reference the vectors are built with. The plugin's Signer (PHP) and the core
// package's sign() and verify() (Web Crypto) are each tested against the vectors, not this code.
import { createHmac, timingSafeEqual } from 'node:crypto';

export const WINDOW_SECONDS = 300;
export const TIMESTAMP_HEADER = 'X-WPDoctor-Timestamp';
export const SIGNATURE_HEADER = 'X-WPDoctor-Signature';
export const RESULTS = ['valid', 'expired', 'future', 'bad-signature', 'malformed'];

const TIMESTAMP_PATTERN = /^[0-9]{1,15}$/;
const SIGNATURE_PATTERN = /^sha256=[0-9a-f]{64}$/;

/**
 * The string that is signed: the timestamp header as sent, the method in uppercase, the path and
 * query string as sent (not decoded), and the raw body, joined with dots.
 *
 * @param {string} timestamp
 * @param {string} method
 * @param {string} path
 * @param {string} body
 * @returns {string}
 */
export function signingMessage(timestamp, method, path, body) {
	return `${timestamp}.${method.toUpperCase()}.${path}.${body}`;
}

/**
 * The X-WPDoctor-Signature value for a request.
 *
 * @param {string} secret
 * @param {string} timestamp
 * @param {string} method
 * @param {string} path
 * @param {string} body
 * @returns {string}
 */
export function signature(secret, timestamp, method, path, body) {
	if (secret === '') {
		throw new Error('no secret to sign with');
	}
	const hmac = createHmac('sha256', Buffer.from(secret, 'utf8'));
	hmac.update(Buffer.from(signingMessage(timestamp, method, path, body), 'utf8'));
	return `sha256=${hmac.digest('hex')}`;
}

/**
 * Checks a request's signature headers, as the receiver does.
 *
 * @param {{ secret: string, now: number, method: string, path: string, body: string,
 *   timestamp: string | null, signature: string | null }} request The header values are null when
 *   the header is missing.
 * @returns {'valid' | 'expired' | 'future' | 'bad-signature' | 'malformed'}
 */
export function verify({ secret, now, method, path, body, timestamp, signature: given }) {
	if (typeof timestamp !== 'string' || !TIMESTAMP_PATTERN.test(timestamp)) {
		return 'malformed';
	}
	if (typeof given !== 'string' || !SIGNATURE_PATTERN.test(given)) {
		return 'malformed';
	}
	const expected = signature(secret, timestamp, method, path, body);
	if (!timingSafeEqual(Buffer.from(expected), Buffer.from(given))) {
		return 'bad-signature';
	}
	const age = now - Number(timestamp);
	if (age > WINDOW_SECONDS) {
		return 'expired';
	}
	if (-age > WINDOW_SECONDS) {
		return 'future';
	}
	return 'valid';
}

// Invented secrets, at least 32 characters like the ones the plugin generates.
export const SECRET = 'contract-test-secret-0123456789abcdef';
const OTHER_SECRET = 'contract-other-secret-fedcba9876543210';
// 2027-01-01T00:00:00Z.
export const NOW = 1798761600;
const NOTIFY = { method: 'POST', path: '/_wpdoctor/redirect-sync', body: '{"event":"redirects.changed"}' };
const RULES = { method: 'GET', path: '/wp-json/wpdoctor/v1/redirects', body: '' };

/** Requests to sign, each with what it shows. */
const SIGN_CASES = [
	{ name: 'notify from WordPress to the frontend', timestamp: String(NOW), ...NOTIFY },
	{ name: 'rules read from the frontend, no body', timestamp: String(NOW), ...RULES },
	{
		name: 'rules read on a site with plain permalinks: the query string is signed',
		timestamp: String(NOW),
		method: 'GET',
		path: '/?rest_route=/wpdoctor/v1/redirects',
		body: '',
	},
	{
		name: 'WordPress in a subfolder: the whole path is signed',
		timestamp: String(NOW),
		method: 'GET',
		path: '/cms/wp-json/wpdoctor/v1/redirects',
		body: '',
	},
	{
		name: 'the path is signed as sent, not decoded',
		timestamp: String(NOW),
		method: 'GET',
		path: '/wp-json/wpdoctor/v1/redirects?since=2027-01-01T00%3A00%3A00Z',
		body: '',
	},
	{
		name: 'the method is signed in uppercase',
		timestamp: String(NOW),
		method: 'post',
		path: NOTIFY.path,
		body: NOTIFY.body,
	},
	{
		name: 'a body with UTF-8, dots and a newline',
		timestamp: String(NOW),
		method: 'POST',
		path: NOTIFY.path,
		body: '{"event":"redirects.changed","note":"caf\u00e9 \u2713 v1.2.\\n"}\n',
	},
	{ name: 'another secret gives another signature', secret: OTHER_SECRET, timestamp: String(NOW), ...NOTIFY },
	{ name: 'another timestamp gives another signature', timestamp: String(NOW - 1), ...NOTIFY },
];

/**
 * Requests to check, each built from a signed request and then changed. `sign` overrides what
 * was signed; `send` overrides what the receiver sees.
 */
const VERIFY_CASES = [
	{ name: 'signed now', sign: {}, send: {} },
	{ name: 'signed 300 seconds ago: still inside the window', sign: { timestamp: String(NOW - 300) }, send: {} },
	{ name: 'signed 301 seconds ago', sign: { timestamp: String(NOW - 301) }, send: {} },
	{ name: 'signed 300 seconds ahead: still inside the window', sign: { timestamp: String(NOW + 300) }, send: {} },
	{ name: 'signed 301 seconds ahead', sign: { timestamp: String(NOW + 301) }, send: {} },
	{ name: 'a day old', sign: { timestamp: String(NOW - 86400) }, send: {} },
	{ name: 'the method arrives in lowercase', sign: {}, send: { method: 'post' } },
	{ name: 'body changed', sign: {}, send: { body: '{"event":"redirects.changed","x":1}' } },
	{ name: 'path changed', sign: {}, send: { path: '/_wpdoctor/redirect-sync/' } },
	{ name: 'query string added', sign: {}, send: { path: '/_wpdoctor/redirect-sync?x=1' } },
	{ name: 'a signed GET replayed as a POST', sign: { ...RULES }, send: { method: 'POST' } },
	{ name: 'timestamp header changed after signing', sign: {}, send: { timestamp: String(NOW + 1) } },
	{ name: 'signed with another secret', sign: { secret: OTHER_SECRET }, send: {} },
	{
		name: 'signed with another secret, a day ago: the signature is checked before the time',
		sign: { secret: OTHER_SECRET, timestamp: String(NOW - 86400) },
		send: {},
	},
	{ name: 'no timestamp header', sign: {}, send: { timestamp: null } },
	{ name: 'no signature header', sign: {}, send: { signature: null } },
	{ name: 'empty timestamp', sign: {}, send: { timestamp: '' } },
	{ name: 'timestamp with a fraction', sign: { timestamp: `${NOW}.5` }, send: {} },
	{ name: 'negative timestamp', sign: { timestamp: '-5' }, send: {} },
	{ name: 'timestamp with a trailing newline', sign: { timestamp: `${NOW}\n` }, send: {} },
	{
		name: 'timestamp in milliseconds is not malformed, but far in the future',
		sign: { timestamp: `${NOW}000` },
		send: {},
	},
	{ name: 'signature without its sha256= prefix', sign: {}, send: { signature: (s) => s.slice('sha256='.length) } },
	{ name: 'signature in uppercase hex', sign: {}, send: { signature: (s) => `sha256=${s.slice(7).toUpperCase()}` } },
	{ name: 'signature one character short', sign: {}, send: { signature: (s) => s.slice(0, -1) } },
	{ name: 'signature with a trailing newline', sign: {}, send: { signature: (s) => `${s}\n` } },
	{ name: 'another algorithm named', sign: {}, send: { signature: (s) => `sha512=${s.slice(7)}` } },
];

/**
 * The vectors: requests with their message and signature, and received requests with the result
 * the receiver must give.
 *
 * @returns {{ sign: object[], verify: object[] }}
 */
export function signingVectors() {
	const sign = SIGN_CASES.map(({ name, secret = SECRET, timestamp, method, path, body }) => ({
		name,
		secret,
		timestamp,
		method,
		path,
		body,
		message: signingMessage(timestamp, method, path, body),
		signature: signature(secret, timestamp, method, path, body),
	}));

	const verifyVectors = VERIFY_CASES.map(({ name, sign: signed, send }) => {
		const original = { secret: SECRET, timestamp: String(NOW), ...NOTIFY, ...signed };
		const made = signature(original.secret, original.timestamp, original.method, original.path, original.body);
		const request = {
			name,
			secret: SECRET,
			now: NOW,
			method: original.method,
			path: original.path,
			body: original.body,
			timestamp: original.timestamp,
			signature: made,
		};
		for (const [field, value] of Object.entries(send)) {
			request[field] = typeof value === 'function' ? value(made) : value;
		}
		return { ...request, result: verify(request) };
	});

	return { sign, verify: verifyVectors };
}

/**
 * contract/signing.json: the rules in a few fields, then one vector per line.
 *
 * @returns {string}
 */
export function signingContract() {
	const { sign, verify: verifyVectors } = signingVectors();
	const header = {
		algorithm: 'HMAC-SHA256',
		headers: { timestamp: TIMESTAMP_HEADER, signature: SIGNATURE_HEADER },
		message: 'timestamp + "." + METHOD + "." + path + "." + body',
		window: WINDOW_SECONDS,
		results: RESULTS,
	};
	const fields = Object.entries(header).map(([name, value]) => `  ${JSON.stringify(name)}: ${JSON.stringify(value)}`);
	const list = (name, items) =>
		`  ${JSON.stringify(name)}: [\n${items.map((item) => `    ${JSON.stringify(item)}`).join(',\n')}\n  ]`;
	return `{\n${[...fields, list('sign', sign), list('verify', verifyVectors)].join(',\n')}\n}\n`;
}
