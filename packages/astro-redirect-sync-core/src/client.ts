/**
 * A client for the WordPress plugin's REST routes: a `GET` with `If-None-Match` and a check of the
 * payload's `schema` before anyone reads it, and a `POST` of a JSON body. Each request has a
 * timeout and one retry, and is signed with the shared secret or sent with an Application
 * Password.
 */
import { sign, type Verification } from './signing.js';

/** Signs each request with the shared secret, as `signing.json` in the contract describes. */
export interface SecretAuth {
	secret: string;
}

/** Sends a WordPress user's Application Password with HTTP Basic auth. */
export interface ApplicationPasswordAuth {
	username: string;
	/** The Application Password, as WordPress shows it (spaces are fine). */
	applicationPassword: string;
}

export interface WordPressClientOptions {
	/** The WordPress site's address, such as `https://cms.example.com` or `https://example.com/cms`. */
	url: string | URL;
	/**
	 * The REST API's root, when it isn't `{url}/wp-json/`: for example
	 * `https://example.com/?rest_route=/` for a site whose REST API answers only there.
	 */
	restUrl?: string | URL | undefined;
	auth: SecretAuth | ApplicationPasswordAuth;
	/**
	 * How long one attempt may take, in milliseconds, the body included. Default: 6000, so that
	 * a sync's pull of the rules and its report, each with two attempts and the pause between
	 * them, fit inside the 30 seconds Cloudflare Workers give work after the response.
	 */
	timeout?: number | undefined;
	/** The pause before the retry, in milliseconds. Default: 500. */
	retryDelay?: number | undefined;
	/** The `fetch` to use. Default: the global one. */
	fetch?: typeof globalThis.fetch | undefined;
}

export interface GetOptions {
	/** The payload's `schema` this caller reads. Any other is refused. */
	schema: number;
	/** The ETag of the payload the caller holds, sent as `If-None-Match`. */
	ifNoneMatch?: string | undefined;
}

/** A payload with the `schema` the caller asked for. Its other fields are the caller's to check. */
export interface Payload {
	schema: number;
	[field: string]: unknown;
}

export type GetResult =
	| {
			status: 200;
			data: Payload;
			/** The answer's `ETag` header, or null without one. */
			etag: string | null;
	  }
	| {
			/** The caller's payload is still current: `If-None-Match` matched. */
			status: 304;
	  };

/** WordPress's answer to a `POST`: a status from 200 to 299, and the body as JSON. */
export interface PostResult {
	status: number;
	data: unknown;
}

export interface WordPressClient {
	/** The REST API's root that routes are resolved against. */
	readonly restUrl: URL;
	/** The URL a route is requested at. */
	endpoint(route: string): URL;
	/**
	 * Requests a route, such as `wpdoctor/v1/redirects`.
	 *
	 * @throws {WordPressError} When WordPress can't be reached, refuses the request, or answers
	 *   with something that isn't a payload of the schema asked for.
	 */
	get(route: string, options: GetOptions): Promise<GetResult>;
	/**
	 * Sends a JSON body to a route with `POST`, such as the report of a sync to
	 * `wpdoctor/v1/redirects/report`.
	 *
	 * @throws {WordPressError} When WordPress can't be reached, refuses the request (any status
	 *   outside 200–299), or answers with something that isn't JSON.
	 */
	post(route: string, body: unknown): Promise<PostResult>;
}

/**
 * What went wrong:
 *
 * - `timeout`: no complete answer within the timeout.
 * - `network`: WordPress couldn't be reached at all.
 * - `redirect`: WordPress answered with a redirect, which the client doesn't follow (the signature
 *   covers the path, so it wouldn't fit the new one). `location` says where to.
 * - `unauthorized`: 401. `code` is WordPress's error code; `signature` is the plugin's verdict on
 *   the signature when it refused it.
 * - `forbidden`: 403, the user can't do this.
 * - `http`: any other status that isn't 200 or 304.
 * - `invalid-response`: a 200 that isn't JSON, or isn't the payload it should be.
 * - `schema`: a payload of another schema, or none.
 */
export type WordPressErrorKind =
	'timeout' | 'network' | 'redirect' | 'unauthorized' | 'forbidden' | 'http' | 'invalid-response' | 'schema';

export interface WordPressErrorDetails {
	/** The HTTP status, when there was an answer. */
	status?: number | undefined;
	/** WordPress's error code, such as `wpdoctor_signature_invalid`. */
	code?: string | undefined;
	/** Why the plugin refused the signature. */
	signature?: Exclude<Verification, 'valid'> | undefined;
	/** Where a redirect pointed. */
	location?: string | undefined;
	/** How many attempts were made. */
	attempts?: number | undefined;
	cause?: unknown;
}

/** A request to WordPress that failed. The message says what happened, for people. */
export class WordPressError extends Error {
	override readonly name = 'WordPressError';
	readonly kind: WordPressErrorKind;
	readonly status: number | undefined;
	readonly code: string | undefined;
	readonly signature: Exclude<Verification, 'valid'> | undefined;
	readonly location: string | undefined;
	readonly attempts: number;

	constructor(kind: WordPressErrorKind, message: string, details: WordPressErrorDetails = {}) {
		super(message, details.cause === undefined ? undefined : { cause: details.cause });
		this.kind = kind;
		this.status = details.status;
		this.code = details.code;
		this.signature = details.signature;
		this.location = details.location;
		this.attempts = details.attempts ?? 1;
	}
}

const DEFAULT_TIMEOUT = 6000;
const DEFAULT_RETRY_DELAY = 500;
const MAX_MESSAGE_LENGTH = 300;
const REFUSED_SIGNATURES: readonly string[] = ['malformed', 'bad-signature', 'expired', 'future'];

/** A URL option, checked: http or https, with no fragment. */
function siteUrl(value: string | URL, name: string): URL {
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		throw new TypeError(`${name} isn't a URL: ${String(value)}`);
	}
	if (url.protocol !== 'https:' && url.protocol !== 'http:') {
		throw new TypeError(`${name} must be an http or https URL: ${url.href}`);
	}
	if (url.hash !== '') {
		throw new TypeError(`${name} can't have a fragment: ${url.href}`);
	}
	return url;
}

function withTrailingSlash(url: URL): URL {
	const copy = new URL(url);
	if (!copy.pathname.endsWith('/')) {
		copy.pathname += '/';
	}
	return copy;
}

function restRoot(options: WordPressClientOptions): URL {
	const site = siteUrl(options.url, 'url');
	if (site.search !== '') {
		throw new TypeError(`url can't have a query string: ${site.href}. Set restUrl for a REST API that needs one.`);
	}
	if (options.restUrl !== undefined) {
		const root = siteUrl(options.restUrl, 'restUrl');
		return root.searchParams.has('rest_route') ? root : withTrailingSlash(root);
	}
	return new URL('wp-json/', withTrailingSlash(site));
}

/**
 * A route's URL under the REST root. With a `rest_route` root the route goes into that parameter,
 * with its slashes as they are, as WordPress writes such links itself.
 */
function routeUrl(root: URL, route: string): URL {
	const relative = route.replace(/^\/+/, '');
	const url = new URL(root);
	const base = url.searchParams.get('rest_route');
	if (base === null) {
		url.pathname += relative;
		return url;
	}
	const value = (base.endsWith('/') ? base : `${base}/`) + relative;
	const others = url.search
		.slice(1)
		.split('&')
		.filter((pair) => pair !== '' && pair !== 'rest_route' && !pair.startsWith('rest_route='));
	url.search = [`rest_route=${encodeURIComponent(value).replaceAll('%2F', '/')}`, ...others].join('&');
	return url;
}

/** Base64 of the UTF-8 bytes, as HTTP Basic auth wants for names outside ASCII. */
function base64(text: string): string {
	let binary = '';
	for (const byte of new TextEncoder().encode(text)) {
		binary += String.fromCharCode(byte);
	}
	return btoa(binary);
}

function shorten(text: string): string {
	const flat = text.replace(/\s+/g, ' ').trim();
	return flat.length > MAX_MESSAGE_LENGTH ? `${flat.slice(0, MAX_MESSAGE_LENGTH - 1)}…` : flat;
}

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** WordPress's REST error, `{ code, message, data: { status, … } }`, from an answer's body. */
function restError(body: string): { code?: string; message?: string; signature?: Exclude<Verification, 'valid'> } {
	let parsed: unknown;
	try {
		parsed = JSON.parse(body);
	} catch {
		return {};
	}
	if (!isObject(parsed)) {
		return {};
	}
	const error: { code?: string; message?: string; signature?: Exclude<Verification, 'valid'> } = {};
	if (typeof parsed.code === 'string') {
		error.code = parsed.code;
	}
	if (typeof parsed.message === 'string') {
		error.message = shorten(parsed.message);
	}
	const signature = isObject(parsed.data) ? parsed.data.signature : undefined;
	if (typeof signature === 'string' && REFUSED_SIGNATURES.includes(signature)) {
		error.signature = signature as Exclude<Verification, 'valid'>;
	}
	return error;
}

const SIGNATURE_MESSAGES: Record<Exclude<Verification, 'valid'>, string> = {
	malformed: "WordPress found the request's signature headers malformed.",
	'bad-signature': 'WordPress refused the signature: the secret here differs from the one in WordPress.',
	expired: "WordPress refused the signature as too old: this server's clock is more than 5 minutes behind WordPress's.",
	future:
		"WordPress refused the signature as too new: this server's clock is more than 5 minutes ahead of WordPress's.",
};

function unauthorizedMessage(auth: WordPressClientOptions['auth'], error: ReturnType<typeof restError>): string {
	if (error.signature !== undefined) {
		return SIGNATURE_MESSAGES[error.signature];
	}
	if (error.code === 'wpdoctor_no_secret') {
		return "WordPress has no secret set, or one shorter than 32 characters, so it can't check the signature.";
	}
	const said = error.message === undefined ? '' : ` It said: ${error.message}`;
	return 'secret' in auth
		? `WordPress refused the signed request (401${error.code === undefined ? '' : ` ${error.code}`}).${said}`
		: `WordPress refused the Application Password (401${error.code === undefined ? '' : ` ${error.code}`}).${said}`;
}

/** What one attempt sends: a GET of a payload, or a POST of a JSON body. */
type Sent = { method: 'GET'; get: GetOptions } | { method: 'POST'; body: string };

/** WordPress's refusal of a request, as a WordPressError. */
function failure(auth: WordPressClientOptions['auth'], status: number, body: string): WordPressError {
	const error = restError(body);
	const details = { status, code: error.code, signature: error.signature };
	if (status === 401) {
		return new WordPressError('unauthorized', unauthorizedMessage(auth, error), details);
	}
	const said = error.message === undefined ? '' : `: ${error.message}`;
	const code = error.code === undefined ? '' : ` ${error.code}`;
	if (status === 403) {
		return new WordPressError(
			'forbidden',
			`WordPress refused the request (403${code}): the user isn't allowed to do this${said}`,
			details,
		);
	}
	return new WordPressError('http', `WordPress answered ${String(status)}${code}${said || '.'}`, details);
}

class Attempt<T> {
	constructor(
		private readonly options: WordPressClientOptions,
		private readonly url: URL,
		private readonly sent: Sent,
	) {}

	private async headers(): Promise<Record<string, string>> {
		const headers: Record<string, string> = { Accept: 'application/json' };
		const { sent } = this;
		if (sent.method === 'GET' && sent.get.ifNoneMatch !== undefined) {
			headers['If-None-Match'] = sent.get.ifNoneMatch;
		}
		if (sent.method === 'POST') {
			headers['Content-Type'] = 'application/json';
		}
		const { auth } = this.options;
		if ('secret' in auth) {
			const path = this.url.pathname + this.url.search;
			Object.assign(
				headers,
				await sign(auth.secret, { method: sent.method, path, body: sent.method === 'POST' ? sent.body : '' }),
			);
		} else {
			headers.Authorization = `Basic ${base64(`${auth.username}:${auth.applicationPassword}`)}`;
		}
		return headers;
	}

	/** The answer, or the error the attempt ended with: always a WordPressError. */
	async run(): Promise<T | WordPressError> {
		const timeout = this.options.timeout ?? DEFAULT_TIMEOUT;
		const controller = new AbortController();
		const timer = setTimeout(() => {
			controller.abort();
		}, timeout);
		try {
			return await this.request(controller.signal);
		} catch (error) {
			if (error instanceof WordPressError) {
				return error;
			}
			if (controller.signal.aborted) {
				return new WordPressError(
					'timeout',
					`WordPress didn't answer ${this.url.href} within ${String(timeout / 1000)} s.`,
					{
						cause: error,
					},
				);
			}
			const reason = error instanceof Error ? error.message : String(error);
			return new WordPressError('network', `Couldn't reach WordPress at ${this.url.origin}: ${reason}`, {
				cause: error,
			});
		} finally {
			clearTimeout(timer);
		}
	}

	private async request(signal: AbortSignal): Promise<T> {
		const fetcher = this.options.fetch ?? globalThis.fetch;
		const { sent } = this;
		const response = await fetcher(this.url, {
			method: sent.method,
			headers: await this.headers(),
			...(sent.method === 'POST' ? { body: sent.body } : {}),
			redirect: 'manual',
			signal,
		});
		const { status } = response;

		if (status === 304 && sent.method === 'GET') {
			await response.body?.cancel();
			return { status: 304 } as T;
		}
		if (status >= 300 && status < 400) {
			await response.body?.cancel();
			const location = response.headers.get('Location') ?? undefined;
			throw new WordPressError(
				'redirect',
				`WordPress redirected ${this.url.href} to ${location ?? 'another address'} (${String(status)}): set the WordPress URL to the address it redirects to.`,
				{ status, location },
			);
		}

		const body = await response.text();
		if (sent.method === 'POST') {
			if (status < 200 || status >= 300) {
				throw failure(this.options.auth, status, body);
			}
			return { status, data: this.json(response, status, body) } as T;
		}
		if (status !== 200) {
			throw failure(this.options.auth, status, body);
		}

		const data = this.json(response, status, body);
		if (!isObject(data) || !('schema' in data)) {
			throw new WordPressError(
				'schema',
				`WordPress's answer from ${this.url.href} isn't a WPDoctor payload: it has no schema.`,
				{
					status,
				},
			);
		}
		if (data.schema !== sent.get.schema) {
			throw new WordPressError(
				'schema',
				`WordPress answered with schema ${JSON.stringify(data.schema)}, and this package reads schema ${String(sent.get.schema)}. Update the WordPress plugin and the Astro packages to versions that match.`,
				{ status },
			);
		}
		return { status: 200, data: data as Payload, etag: response.headers.get('ETag') } as T;
	}

	/** The body as JSON. */
	private json(response: Response, status: number, body: string): unknown {
		try {
			return JSON.parse(body);
		} catch (error) {
			const type = response.headers.get('Content-Type') ?? 'none';
			throw new WordPressError(
				'invalid-response',
				`WordPress's answer from ${this.url.href} isn't JSON (Content-Type: ${type}).`,
				{ status, cause: error },
			);
		}
	}
}

/** Worth a second try: WordPress may answer next time. */
function retryable(error: WordPressError): boolean {
	return error.kind === 'timeout' || error.kind === 'network' || (error.kind === 'http' && (error.status ?? 0) >= 500);
}

/** The second attempt's error, saying there were two. */
function retried(error: WordPressError): WordPressError {
	return new WordPressError(error.kind, `${error.message} (tried twice)`, {
		status: error.status,
		code: error.code,
		signature: error.signature,
		location: error.location,
		attempts: 2,
		cause: error.cause,
	});
}

function pause(milliseconds: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

/**
 * A client for a WordPress site with the WPDoctor plugin.
 *
 * Each request gets a timeout that covers the body too, and one retry after a short pause when it
 * timed out, couldn't connect, or got a 5xx answer; a signed request is signed again for the
 * retry. Redirects aren't followed.
 *
 * @throws {TypeError} When an option is invalid.
 */
export function wordpressClient(options: WordPressClientOptions): WordPressClient {
	const restUrl = restRoot(options);
	const { auth } = options;
	if ('secret' in auth && auth.secret === '') {
		throw new TypeError('auth.secret is empty.');
	}
	if ('username' in auth && (auth.username === '' || auth.applicationPassword === '')) {
		throw new TypeError('auth needs both a username and an Application Password.');
	}
	for (const name of ['timeout', 'retryDelay'] as const) {
		const value = options[name];
		if (value !== undefined && (!Number.isFinite(value) || value < 0)) {
			throw new TypeError(`${name} must be a number of milliseconds: ${String(value)}`);
		}
	}

	const endpoint = (route: string): URL => routeUrl(restUrl, route);

	return {
		restUrl: new URL(restUrl),
		endpoint,
		get: (route, getOptions) =>
			withRetry(() => new Attempt<GetResult>(options, endpoint(route), { method: 'GET', get: getOptions }).run()),
		post: (route, body) => {
			const json = JSON.stringify(body);
			return withRetry(() => new Attempt<PostResult>(options, endpoint(route), { method: 'POST', body: json }).run());
		},
	};

	/** One attempt, and a second after a pause when the first may succeed next time. */
	async function withRetry<T>(attempt: () => Promise<T | WordPressError>): Promise<T> {
		const first = await attempt();
		if (!(first instanceof WordPressError)) {
			return first;
		}
		if (!retryable(first)) {
			throw first;
		}
		await pause(options.retryDelay ?? DEFAULT_RETRY_DELAY);
		const second = await attempt();
		if (second instanceof WordPressError) {
			throw retried(second);
		}
		return second;
	}
}
