/**
 * The request signature that WordPress and the frontend share, on Web Crypto only, so it runs on
 * Node, Workers and Deno alike.
 *
 * A signed request carries two headers: `X-WPDoctor-Timestamp`, the time of signing in Unix
 * seconds, and `X-WPDoctor-Signature`, `sha256=` and the lowercase hex HMAC-SHA256 of
 * `timestamp.METHOD.path.body`, keyed with the shared secret:
 *
 * - `timestamp` is the timestamp header as sent.
 * - `METHOD` is the HTTP method in uppercase.
 * - `path` is the request target as sent, not decoded: the path, with the query string if any.
 * - `body` is the raw body, empty for a `GET`.
 *
 * The receiver checks the format, then the signature (in constant time), then the time, and gives
 * the first result that fails. So `expired` and `future` always mean the secret is right and only
 * the clocks disagree. The rules and their test vectors are in the packages repository's
 * `contract/signing.json`, which the WordPress plugin is tested against too.
 */

/** The header with the time of signing, in Unix seconds. */
export const TIMESTAMP_HEADER = 'X-WPDoctor-Timestamp';

/** The header with the signature. */
export const SIGNATURE_HEADER = 'X-WPDoctor-Signature';

/** How far, in seconds, a timestamp may be from the receiver's clock, either way. */
export const SIGNATURE_WINDOW = 300;

/**
 * The shortest secret, in UTF-8 bytes, that either side uses. The plugin generates 64 hex
 * characters, and ignores a secret shorter than this.
 */
export const MIN_SECRET_LENGTH = 32;

/**
 * What the receiver makes of a request's signature headers:
 *
 * - `valid`: signed with the secret, within the window.
 * - `malformed`: a header is missing, the timestamp isn't 1–15 digits, or the signature isn't
 *   `sha256=` and 64 lowercase hex digits.
 * - `bad-signature`: not signed with this secret, or the request changed after signing.
 * - `expired`: signed with the secret, more than {@link SIGNATURE_WINDOW} seconds ago.
 * - `future`: signed with the secret, more than {@link SIGNATURE_WINDOW} seconds ahead.
 */
export type Verification = 'valid' | 'malformed' | 'bad-signature' | 'expired' | 'future';

/** A request to sign: what the signature covers. */
export interface SigningRequest {
	/** The HTTP method. Signed in uppercase. */
	method: string;
	/** The request target as sent, not decoded: the path, with the query string if any. */
	path: string;
	/** The raw body: a string is signed as UTF-8. Default: empty. */
	body?: string | Uint8Array | undefined;
}

/** A request as the receiver got it. */
export interface ReceivedRequest extends SigningRequest {
	/** The timestamp header's value, or null when it is missing. */
	timestamp: string | null;
	/** The signature header's value, or null when it is missing. */
	signature: string | null;
}

/** The two headers of a signed request. */
export interface SignatureHeaders {
	[TIMESTAMP_HEADER]: string;
	[SIGNATURE_HEADER]: string;
}

const TIMESTAMP_PATTERN = /^[0-9]{1,15}$/;
const SIGNATURE_PATTERN = /^sha256=[0-9a-f]{64}$/;
const SIGNATURE_PREFIX = 'sha256=';
const encoder = new TextEncoder();

/** The current time in Unix seconds. */
function currentTime(): number {
	return Math.floor(Date.now() / 1000);
}

/**
 * Whether a secret is long enough to use: at least {@link MIN_SECRET_LENGTH} bytes in UTF-8, as
 * the plugin counts.
 */
export function isUsableSecret(secret: string): boolean {
	return encoder.encode(secret).length >= MIN_SECRET_LENGTH;
}

/**
 * The string that is signed, with the body as text. The signature covers its UTF-8 bytes, or,
 * when the body is bytes, the bytes of everything before the body followed by the body.
 */
export function signingMessage(timestamp: string, method: string, path: string, body = ''): string {
	return `${timestamp}.${upperCase(method)}.${path}.${body}`;
}

/**
 * The method in uppercase, ASCII letters only, as the plugin's `strtoupper()` does. A method is
 * an HTTP token, so nothing else could change.
 */
function upperCase(method: string): string {
	return method.replace(/[a-z]+/g, (letters) => letters.toUpperCase());
}

function messageBytes(timestamp: string, request: SigningRequest): Uint8Array<ArrayBuffer> {
	const { body = '' } = request;
	if (typeof body === 'string') {
		return encoder.encode(signingMessage(timestamp, request.method, request.path, body));
	}
	const head = encoder.encode(signingMessage(timestamp, request.method, request.path));
	const bytes = new Uint8Array(head.length + body.length);
	bytes.set(head);
	bytes.set(body, head.length);
	return bytes;
}

async function hmac(secret: string, message: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
	if (secret === '') {
		throw new TypeError('There is no secret to sign with.');
	}
	const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
		'sign',
	]);
	return new Uint8Array(await crypto.subtle.sign('HMAC', key, message));
}

function toHex(bytes: Uint8Array): string {
	let hex = '';
	for (const byte of bytes) {
		hex += byte.toString(16).padStart(2, '0');
	}
	return hex;
}

/**
 * Compares two strings without stopping at the first difference, so the time it takes doesn't
 * tell how much of a forged signature was right. Both are signature headers that passed the format
 * check: ASCII, and of the same length.
 */
function constantTimeEqual(expected: string, given: string): boolean {
	let difference = 0;
	for (let index = 0; index < expected.length; index++) {
		difference |= expected.charCodeAt(index) ^ given.charCodeAt(index);
	}
	return difference === 0;
}

/**
 * The `X-WPDoctor-Signature` value for a request signed at `timestamp`.
 *
 * @throws {TypeError} When the secret is empty.
 */
export async function signature(secret: string, timestamp: string, request: SigningRequest): Promise<string> {
	return SIGNATURE_PREFIX + toHex(await hmac(secret, messageBytes(timestamp, request)));
}

/**
 * The two headers for a request, signed at `now`.
 *
 * @param now The time to sign at, in Unix seconds. Default: the current time.
 * @throws {TypeError} When the secret is empty, or `now` isn't a time.
 */
export async function sign(secret: string, request: SigningRequest, now = currentTime()): Promise<SignatureHeaders> {
	if (!Number.isFinite(now) || now < 0) {
		throw new TypeError(`Can't sign at ${String(now)}: the time must be Unix seconds.`);
	}
	const timestamp = String(Math.floor(now));
	return {
		[TIMESTAMP_HEADER]: timestamp,
		[SIGNATURE_HEADER]: await signature(secret, timestamp, request),
	};
}

/**
 * Checks a request's signature headers: the format first, then the signature, then the time.
 *
 * @param now The receiver's time, in Unix seconds. Default: the current time.
 * @throws {TypeError} When the secret is empty.
 */
export async function verify(secret: string, request: ReceivedRequest, now = currentTime()): Promise<Verification> {
	if (secret === '') {
		throw new TypeError('There is no secret to check the signature with.');
	}
	const { timestamp, signature: given } = request;
	if (timestamp === null || !TIMESTAMP_PATTERN.test(timestamp)) {
		return 'malformed';
	}
	if (given === null || !SIGNATURE_PATTERN.test(given)) {
		return 'malformed';
	}
	if (!constantTimeEqual(await signature(secret, timestamp, request), given)) {
		return 'bad-signature';
	}
	const age = now - Number(timestamp);
	if (age > SIGNATURE_WINDOW) {
		return 'expired';
	}
	if (-age > SIGNATURE_WINDOW) {
		return 'future';
	}
	return 'valid';
}
