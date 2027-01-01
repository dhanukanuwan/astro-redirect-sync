// The notify: how WordPress tells a frontend that the rules changed, what the frontend answers,
// and the example of both in contract/notify.json.
//
// WordPress sends each frontend
//
//   POST {frontend}{syncPath}
//   Content-Type: application/json
//   {"event":"redirects.changed"}
//
// signed as signing.json describes. The sync path is /_wpdoctor/redirect-sync unless the site
// sets another, the same on WordPress (its Sync path setting) and on the frontend (the
// integration's syncPath option). The signed path is the frontend URL's own path followed by the
// sync path, so a frontend below a path (https://example.com/shop) signs
// /shop/_wpdoctor/redirect-sync. The frontend checks the signature, pulls the rules from the rules
// endpoint, stores them and answers with JSON:
//
//   200 { version, count, changed, uncompilable,      the rules it now holds
//         trailingSlash }
//   401 { error: 'signature', signature, message }     the signature failed: `signature` is the
//                                                      result, as in signing.json
//   503 { error: 'no-secret', message }                the frontend has no secret to check with
//   502 { error: 'wordpress' | 'storage', message }    pulling or storing the rules failed
//
// The 200 answer: `version` is the payload's version, `count` the number of its rules, `changed`
// whether the frontend held another version before, and `uncompilable` the IDs of regex rules
// JavaScript can't compile, which never match there. `trailingSlash` is `{ setting, unreachable }`:
// the frontend's trailingSlash setting (Astro's: always, never or ignore) and the IDs of the rules
// it keeps from ever firing, because the frontend redirects every path they match to add or take
// away a trailing slash before the rules are tried. The example's answers are those for the
// payload in payload.json, on a frontend with trailingSlash: 'always'.
import { payloadExample } from './payload.mjs';
import { NOW, RESULTS, SECRET, SIGNATURE_HEADER, TIMESTAMP_HEADER, signature, verify } from './signing.mjs';

/** The sync path when the site sets none. */
export const SYNC_PATH = '/_wpdoctor/redirect-sync';

/** The longest sync path, in characters. */
export const SYNC_PATH_MAX = 200;
export const BODY = JSON.stringify({ event: 'redirects.changed' });

/** Each error code, with the status it comes with. */
export const ERRORS = { signature: 401, 'no-secret': 503, wordpress: 502, storage: 502 };

const SUCCESS_FIELDS = ['changed', 'count', 'trailingSlash', 'uncompilable', 'version'];

/** The values of the frontend's trailingSlash setting. */
export const TRAILING_SLASH_SETTINGS = ['always', 'never', 'ignore'];
const VERSION = /^[0-9a-f]{64}$/;

/** The payload.json rules the frontend can't compile: rule 13's possessive quantifier. */
const UNCOMPILABLE = [13];

/**
 * The payload.json rules a frontend with trailingSlash: 'always' keeps from firing: rule 2,
 * /Blog/Post, has no trailing slash and doesn't ignore it.
 */
const TRAILING_SLASH = { setting: 'always', unreachable: [2] };

const FRONTENDS = [
	{ name: 'a frontend at the root of its host', frontend: 'https://www.example.com', syncPath: SYNC_PATH },
	{
		name: 'a frontend below a path: the path is signed too',
		frontend: 'https://example.com/shop',
		syncPath: SYNC_PATH,
	},
	{
		name: "a sync path of its own, after the frontend's path",
		frontend: 'https://example.com/shop',
		syncPath: '/hooks/redirect-sync',
	},
];

/** A segment: unreserved characters only, so the path is the same encoded and decoded. */
const SEGMENT = /^[A-Za-z0-9._~-]+$/;

/**
 * Why a sync path isn't valid, or null when it is. A sync path is "/" followed by one or more
 * segments separated by "/", each made of A-Z, a-z, 0-9, ".", "_", "~" and "-" and neither "." nor
 * "..", with no trailing slash, at most SYNC_PATH_MAX characters. Compared as is: no trimming, no
 * case folding.
 *
 * @param {unknown} path
 * @returns {string | null}
 */
export function syncPathProblem(path) {
	if (typeof path !== 'string') {
		return 'is not a string';
	}
	if (path.length > SYNC_PATH_MAX) {
		return `is longer than ${SYNC_PATH_MAX} characters`;
	}
	if (!path.startsWith('/')) {
		return 'does not start with /';
	}
	if (path === '/' || path.endsWith('/')) {
		return 'ends with /';
	}
	for (const segment of path.slice(1).split('/')) {
		if (segment === '') {
			return 'has an empty segment';
		}
		if (segment === '.' || segment === '..') {
			return `has a ${segment} segment`;
		}
		if (!SEGMENT.test(segment)) {
			return `has a segment with a character other than A-Z, a-z, 0-9, ".", "_", "~" and "-": ${segment}`;
		}
	}
	return null;
}

/** Sync paths that are valid, each with what it shows. */
const VALID_SYNC_PATHS = [
	{ path: SYNC_PATH, why: 'the default' },
	{ path: '/hooks/redirect-sync', why: 'two segments' },
	{ path: '/sync', why: 'one segment' },
	{ path: '/.well-known/wpdoctor-sync', why: 'a segment may start with a dot' },
	{ path: '/A~b_c-d.1', why: 'every allowed character, in either case' },
	{ path: `/${'a'.repeat(SYNC_PATH_MAX - 1)}`, why: `${SYNC_PATH_MAX} characters, the longest allowed` },
];

/** Sync paths that aren't valid, each with why. */
const INVALID_SYNC_PATHS = [
	{ path: '', why: 'empty' },
	{ path: '/', why: 'no segment' },
	{ path: '_wpdoctor/redirect-sync', why: 'no leading /' },
	{ path: '/_wpdoctor/redirect-sync/', why: 'a trailing /' },
	{ path: '/_wpdoctor//redirect-sync', why: 'an empty segment' },
	{ path: '/_wpdoctor/./redirect-sync', why: 'a . segment' },
	{ path: '/_wpdoctor/../redirect-sync', why: 'a .. segment' },
	{ path: ' /_wpdoctor/redirect-sync', why: 'a space: nothing is trimmed' },
	{ path: '/redirect%20sync', why: 'percent-encoding' },
	{ path: '/redirect-sync?token=1', why: 'a query string' },
	{ path: '/redirect-sync#top', why: 'a fragment' },
	{ path: '/[slug]/redirect-sync', why: "brackets, a route parameter in Astro's syntax" },
	{ path: '/ändern', why: 'a character outside ASCII' },
	{ path: '\\redirect-sync', why: 'a backslash' },
	{ path: 'https://example.com/redirect-sync', why: 'a URL, not a path' },
	{ path: `/${'a'.repeat(SYNC_PATH_MAX)}`, why: `${SYNC_PATH_MAX + 1} characters` },
];

/**
 * The notify WordPress sends to a frontend.
 *
 * @param {string} frontend The frontend's URL, without a trailing slash.
 * @param {string} [secret]
 * @param {number} [now] The time of signing, in Unix seconds.
 * @param {string} [syncPath] A valid sync path.
 */
export function notifyRequest(frontend, secret = SECRET, now = NOW, syncPath = SYNC_PATH) {
	const { pathname } = new URL(frontend);
	const path = `${pathname === '/' ? '' : pathname}${syncPath}`;
	const timestamp = String(now);
	return {
		method: 'POST',
		url: `${frontend}${syncPath}`,
		path,
		headers: {
			'Content-Type': 'application/json',
			[TIMESTAMP_HEADER]: timestamp,
			[SIGNATURE_HEADER]: signature(secret, timestamp, 'POST', path, BODY),
		},
		body: BODY,
	};
}

/** What the frontend says when the signature fails, for each result. */
const SIGNATURE_MESSAGES = {
	'bad-signature': "The signature doesn't match: WordPress and this site have different secrets.",
	malformed: 'The signature headers are missing or malformed.',
	expired: "The signature is right, but it is more than 300 seconds old by this site's clock.",
	future: "The signature is right, but it is more than 300 seconds ahead of this site's clock.",
};

/**
 * The example: the two requests, and every kind of answer, for the payload in payload.json.
 */
export function notifyExample() {
	const { payload } = payloadExample();
	const held = { version: payload.version, count: payload.rules.length };
	const signatureAnswers = RESULTS.filter((result) => result !== 'valid').map((result) => ({
		name: result,
		when: `The signature check gave ${result}`,
		status: ERRORS.signature,
		body: { error: 'signature', signature: result, message: SIGNATURE_MESSAGES[result] },
	}));
	return {
		syncPath: { default: SYNC_PATH, max: SYNC_PATH_MAX, valid: VALID_SYNC_PATHS, invalid: INVALID_SYNC_PATHS },
		body: BODY,
		secret: SECRET,
		now: NOW,
		requests: FRONTENDS.map(({ name, frontend, syncPath }) => ({
			name,
			frontend,
			syncPath,
			...notifyRequest(frontend, SECRET, NOW, syncPath),
		})),
		answers: [
			{
				name: 'synced',
				when: "The frontend pulled the rules and stored a version it didn't have",
				status: 200,
				body: { ...held, changed: true, uncompilable: UNCOMPILABLE, trailingSlash: TRAILING_SLASH },
			},
			{
				name: 'unchanged',
				when: 'The frontend pulled the rules and already had their version',
				status: 200,
				body: { ...held, changed: false, uncompilable: UNCOMPILABLE, trailingSlash: TRAILING_SLASH },
			},
			...signatureAnswers,
			{
				name: 'no-secret',
				when: 'The frontend has no secret configured',
				status: ERRORS['no-secret'],
				body: { error: 'no-secret', message: 'This site has no WPDOCTOR_SECRET to check the signature with.' },
			},
			{
				name: 'wordpress',
				when: 'Pulling the rules from WordPress failed',
				status: ERRORS.wordpress,
				body: {
					error: 'wordpress',
					message: 'WordPress answered 503 (wpdoctor_rules_unavailable) to the rules request.',
				},
			},
			{
				name: 'storage',
				when: 'Storing the rules failed',
				status: ERRORS.storage,
				body: { error: 'storage', message: 'The rules could not be written to storage.' },
			},
		],
	};
}

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const isRuleIds = (ids) =>
	Array.isArray(ids) && ids.every((id, i) => Number.isInteger(id) && id > 0 && (i === 0 || id > ids[i - 1]));
const sameKeys = (value, keys) => JSON.stringify(Object.keys(value).sort()) === JSON.stringify([...keys].sort());

/**
 * Problems with one answer's status and body. Empty when there are none.
 *
 * @param {{ status: unknown, body: unknown }} answer
 * @returns {string[]}
 */
export function answerProblems({ status, body }) {
	if (!isObject(body)) {
		return ['the body is not an object'];
	}
	if (status === 200) {
		if (!sameKeys(body, SUCCESS_FIELDS)) {
			return [`a 200 answer's fields are ${Object.keys(body).join(', ')}; expected ${SUCCESS_FIELDS.join(', ')}`];
		}
		const problems = [];
		if (typeof body.version !== 'string' || !VERSION.test(body.version)) {
			problems.push(`version ${JSON.stringify(body.version)} is not 64 lowercase hex digits`);
		}
		if (!Number.isInteger(body.count) || body.count < 0) {
			problems.push(`count ${JSON.stringify(body.count)} is not a whole number`);
		}
		if (typeof body.changed !== 'boolean') {
			problems.push(`changed ${JSON.stringify(body.changed)} is not a boolean`);
		}
		if (!isRuleIds(body.uncompilable)) {
			problems.push('uncompilable is not a list of rule IDs in ascending order, without repeats');
		}
		const slash = body.trailingSlash;
		if (!isObject(slash) || !sameKeys(slash, ['setting', 'unreachable'])) {
			problems.push('trailingSlash is not an object of setting and unreachable');
		} else {
			if (!TRAILING_SLASH_SETTINGS.includes(slash.setting)) {
				problems.push(
					`trailingSlash.setting ${JSON.stringify(slash.setting)} is not one of ${TRAILING_SLASH_SETTINGS.join(', ')}`,
				);
			}
			if (!isRuleIds(slash.unreachable)) {
				problems.push('trailingSlash.unreachable is not a list of rule IDs in ascending order, without repeats');
			}
		}
		return problems;
	}

	if (!Object.hasOwn(ERRORS, body.error)) {
		return [`error ${JSON.stringify(body.error)} is not one of ${Object.keys(ERRORS).join(', ')}`];
	}
	const problems = [];
	if (status !== ERRORS[body.error]) {
		problems.push(`error ${body.error} comes with status ${ERRORS[body.error]}, not ${JSON.stringify(status)}`);
	}
	const fields = body.error === 'signature' ? ['error', 'signature', 'message'] : ['error', 'message'];
	if (!sameKeys(body, fields)) {
		problems.push(`a ${body.error} answer's fields are ${Object.keys(body).join(', ')}; expected ${fields.join(', ')}`);
	}
	if (body.error === 'signature' && (body.signature === 'valid' || !RESULTS.includes(body.signature))) {
		problems.push(`signature ${JSON.stringify(body.signature)} is not a failed result from signing.json`);
	}
	if (typeof body.message !== 'string' || body.message === '') {
		problems.push('message is not a non-empty string');
	}
	return problems;
}

/**
 * Problems with the example as a whole: each request is signed right, each answer is valid, every
 * failure has an answer, and the 200 answers are those for payload.json's payload.
 *
 * @param {ReturnType<typeof notifyExample>} example
 * @returns {string[]}
 */
export function notifyProblems(example) {
	const problems = [];
	const { syncPath } = example;
	if (syncPath.default !== SYNC_PATH || syncPath.max !== SYNC_PATH_MAX) {
		problems.push(
			`the default sync path ${JSON.stringify(syncPath.default)} is not ${SYNC_PATH}, or its longest is not ${SYNC_PATH_MAX}`,
		);
	}
	for (const { path, why } of syncPath.valid) {
		const problem = syncPathProblem(path);
		if (problem !== null) {
			problems.push(`valid sync path ${JSON.stringify(path)} (${why}) ${problem}`);
		}
	}
	for (const { path, why } of syncPath.invalid) {
		if (syncPathProblem(path) === null) {
			problems.push(`invalid sync path ${JSON.stringify(path)} (${why}) is valid`);
		}
	}

	for (const request of example.requests) {
		const { name, frontend, syncPath: requestPath, ...sent } = request;
		if (syncPathProblem(requestPath) !== null) {
			problems.push(`request "${name}" has an invalid sync path`);
		}
		const expected = notifyRequest(frontend, example.secret, example.now, requestPath);
		if (JSON.stringify(sent) !== JSON.stringify(expected)) {
			problems.push(`request "${name}" is not the notify for ${frontend} at ${requestPath}`);
		}
		const result = verify({
			secret: example.secret,
			now: example.now,
			method: request.method,
			path: request.path,
			body: request.body,
			timestamp: request.headers?.[TIMESTAMP_HEADER] ?? null,
			signature: request.headers?.[SIGNATURE_HEADER] ?? null,
		});
		if (result !== 'valid') {
			problems.push(`request "${name}" is ${result}, not valid`);
		}
	}

	const { payload } = payloadExample();
	const regexIds = new Set(payload.rules.filter((rule) => rule.regex).map((rule) => rule.id));
	const ruleIds = new Set(payload.rules.map((rule) => rule.id));
	for (const answer of example.answers) {
		problems.push(...answerProblems(answer).map((problem) => `answer "${answer.name}": ${problem}`));
		if (answer.status === 200) {
			if (answer.body.version !== payload.version || answer.body.count !== payload.rules.length) {
				problems.push(`answer "${answer.name}" is not for payload.json's version and rule count`);
			}
			if (!answer.body.uncompilable.every((id) => regexIds.has(id))) {
				problems.push(`answer "${answer.name}" lists an uncompilable ID that isn't a regex rule in payload.json`);
			}
			const unreachable = answer.body.trailingSlash?.unreachable;
			if (Array.isArray(unreachable) && !unreachable.every((id) => ruleIds.has(id))) {
				problems.push(`answer "${answer.name}" lists an unreachable ID that isn't a rule in payload.json`);
			}
		}
	}

	const names = example.answers.map((answer) => answer.name);
	const wanted = ['synced', 'unchanged', ...RESULTS.filter((result) => result !== 'valid'), ...Object.keys(ERRORS)];
	for (const name of wanted.filter((entry) => entry !== 'signature')) {
		if (!names.includes(name)) {
			problems.push(`no answer named "${name}"`);
		}
	}
	if (new Set(names).size !== names.length) {
		problems.push('two answers have the same name');
	}
	return problems;
}

/**
 * contract/notify.json: the sync path's rules with one example per line, the fixed parts, then one
 * request and one answer per line.
 *
 * @returns {string}
 */
export function notifyContract() {
	const { syncPath, requests, answers, ...fixed } = notifyExample();
	const lines = (items, indent) => items.map((item) => `${indent}${JSON.stringify(item)}`).join(',\n');
	const list = (name, items) => `  ${JSON.stringify(name)}: [\n${lines(items, '    ')}\n  ]`;
	const paths = [
		`    "default": ${JSON.stringify(syncPath.default)}`,
		`    "max": ${JSON.stringify(syncPath.max)}`,
		`    "valid": [\n${lines(syncPath.valid, '      ')}\n    ]`,
		`    "invalid": [\n${lines(syncPath.invalid, '      ')}\n    ]`,
	];
	const fields = Object.entries(fixed).map(([name, value]) => `  ${JSON.stringify(name)}: ${JSON.stringify(value)}`);
	return `{\n${[`  "syncPath": {\n${paths.join(',\n')}\n  }`, ...fields, list('requests', requests), list('answers', answers)].join(',\n')}\n}\n`;
}
