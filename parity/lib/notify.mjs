// The notify: how WordPress tells a frontend that the rules changed, what the frontend answers, how
// the frontend reports the sync to WordPress afterwards, and the example of all three in
// contract/notify.json.
//
// WordPress sends each frontend
//
//   POST {frontend}{syncPath}
//   Content-Type: application/json
//   {"event":"redirects.changed","id":"<32 lowercase hex digits>"}
//
// signed as signing.json describes, with a new random `id` for each notify. The sync path is
// /_wpdoctor/redirect-sync unless the site sets another, the same on WordPress (its Sync path
// setting) and on the frontend (the integration's syncPath option). The signed path is the frontend
// URL's own path followed by the sync path, so a frontend below a path (https://example.com/shop)
// signs /shop/_wpdoctor/redirect-sync.
//
// The frontend answers at once, with JSON, and does the sync after the answer, so WordPress's PHP
// worker doesn't wait while the frontend pulls the rules from WordPress (which takes another
// worker):
//
//   202 { id }                                         accepted: the frontend will pull the rules
//                                                      and report
//   400 { error: 'request', message }                  the body isn't a notify
//   401 { error: 'signature', signature, message }     the signature failed: `signature` is the
//                                                      result, as in signing.json
//   503 { error: 'no-secret', message }                the frontend has no secret to check with
//   502 { error: 'wordpress', message }                the frontend has no usable WordPress address
//                                                      to pull from and report to
//
// After a 202, the frontend pulls the rules from the rules endpoint, stores them, and reports to
// WordPress: a signed POST {WordPress REST root}wpdoctor/v1/redirects/report with a JSON body, the
// notify's `id` and then either the result or the failure:
//
//   { id, version, count, changed, uncompilable, trailingSlash }   the rules it now holds
//   { id, error: 'wordpress' | 'storage', message }                pulling or storing failed
//
// The result: `version` is the payload's version, `count` the number of its rules, `changed`
// whether the frontend held another version before, and `uncompilable` the IDs of regex rules
// JavaScript can't compile, which never match there. `trailingSlash` is `{ setting, unreachable }`:
// the frontend's trailingSlash setting (Astro's: always, never or ignore) and the IDs of the rules
// it keeps from ever firing, because the frontend redirects every path they match to add or take
// away a trailing slash before the rules are tried. The example's results are those for the
// payload in payload.json, on a frontend with trailingSlash: 'always'.
//
// WordPress records a report only for the last notify it sent that frontend, once. Until a report
// comes it shows the frontend as waiting; with none after REPORT_WAIT seconds it notifies again.
import { payloadExample } from './payload.mjs';
import { NOW, RESULTS, SECRET, SIGNATURE_HEADER, TIMESTAMP_HEADER, signature, verify } from './signing.mjs';

/** The sync path when the site sets none. */
export const SYNC_PATH = '/_wpdoctor/redirect-sync';

/** The longest sync path, in characters. */
export const SYNC_PATH_MAX = 200;

/** The event every notify names. */
export const EVENT = 'redirects.changed';

/** A notify's ID: 32 lowercase hex digits, new for each notify. */
export const ID = /^[0-9a-f]{32}$/;

/** The ID of the example's notify. */
export const EXAMPLE_ID = '5f0c2a9e4b7d4c1e8a3f6b2d9e0c7a14';

/** The body of the notify with an ID. */
export function notifyBody(id = EXAMPLE_ID) {
	return JSON.stringify({ event: EVENT, id });
}

/** The status of the answer that accepts a notify. */
export const ACCEPTED = 202;

/** Each error code of the answer to a notify, with the status it comes with. */
export const ERRORS = { request: 400, signature: 401, 'no-secret': 503, wordpress: 502 };

/** The route the frontend reports to, under WordPress's REST root. */
export const REPORT_ROUTE = 'wpdoctor/v1/redirects/report';

/** The error codes a report can give. */
export const REPORT_ERRORS = ['wordpress', 'storage'];

/** How long WordPress waits for a report, in seconds, before it notifies the frontend again. */
export const REPORT_WAIT = 60;

/** The WordPress site of the example's reports. */
const WORDPRESS = 'https://cms.example.com';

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
 * @param {string} [id] The notify's ID.
 */
export function notifyRequest(frontend, secret = SECRET, now = NOW, syncPath = SYNC_PATH, id = EXAMPLE_ID) {
	const { pathname } = new URL(frontend);
	return signedPost(
		`${frontend}${syncPath}`,
		`${pathname === '/' ? '' : pathname}${syncPath}`,
		notifyBody(id),
		secret,
		now,
	);
}

/**
 * The report a frontend sends to WordPress after a notify.
 *
 * @param {object} report The body: the notify's `id`, then the result or the failure.
 * @param {string} [wordpress] WordPress's address, with its REST API at {wordpress}/wp-json/.
 * @param {string} [secret]
 * @param {number} [now] The time of signing, in Unix seconds.
 */
export function reportRequest(report, wordpress = WORDPRESS, secret = SECRET, now = NOW) {
	const url = new URL(`wp-json/${REPORT_ROUTE}`, `${wordpress}/`);
	return signedPost(url.href, url.pathname, JSON.stringify(report), secret, now);
}

/** A signed POST of a JSON body. */
function signedPost(url, path, body, secret, now) {
	const timestamp = String(now);
	return {
		method: 'POST',
		url,
		path,
		headers: {
			'Content-Type': 'application/json',
			[TIMESTAMP_HEADER]: timestamp,
			[SIGNATURE_HEADER]: signature(secret, timestamp, 'POST', path, body),
		},
		body,
	};
}

/** What the frontend says when the signature fails, for each result. */
const SIGNATURE_MESSAGES = {
	'bad-signature': "The signature doesn't match: WordPress and this site have different secrets.",
	malformed: 'The signature headers are missing or malformed.',
	expired: "The signature is right, but it is more than 300 seconds old by this site's clock.",
	future: "The signature is right, but it is more than 300 seconds ahead of this site's clock.",
};

/** What WordPress answers to a report, each with its status and its REST error code. */
const REPORT_ANSWERS = [
	{
		name: 'recorded',
		when: 'The report is for the last notify sent to a frontend',
		status: 200,
		body: { recorded: true },
	},
	{
		name: 'again',
		when: 'That report was recorded already: the answer is the same, and nothing changes',
		status: 200,
		body: { recorded: true },
	},
	{
		name: 'stale',
		when: 'The ID is not the last notify sent to any frontend: a newer notify replaced it',
		status: 409,
		code: 'wpdoctor_report_stale',
	},
	{ name: 'invalid', when: "The body isn't a report", status: 400, code: 'wpdoctor_report_invalid' },
	{
		name: 'signature',
		when: 'The signature failed: data.signature is the result, as in signing.json',
		status: 401,
		code: 'wpdoctor_signature_invalid',
	},
	{
		name: 'no-secret',
		when: 'WordPress has no usable secret to check it with',
		status: 401,
		code: 'wpdoctor_no_secret',
	},
	{ name: 'unsigned', when: 'The request has no signature', status: 401, code: 'rest_forbidden' },
];

/**
 * The example: the requests, every kind of answer, and the reports, for the payload in payload.json.
 */
export function notifyExample() {
	const { payload } = payloadExample();
	const held = { version: payload.version, count: payload.rules.length };
	const result = { uncompilable: UNCOMPILABLE, trailingSlash: TRAILING_SLASH };
	const signatureAnswers = RESULTS.filter((entry) => entry !== 'valid').map((entry) => ({
		name: entry,
		when: `The signature check gave ${entry}`,
		status: ERRORS.signature,
		body: { error: 'signature', signature: entry, message: SIGNATURE_MESSAGES[entry] },
	}));
	const reports = [
		{
			name: 'synced',
			when: "The frontend pulled the rules and stored a version it didn't have",
			body: { id: EXAMPLE_ID, ...held, changed: true, ...result },
		},
		{
			name: 'unchanged',
			when: 'The frontend pulled the rules and already had their version',
			body: { id: EXAMPLE_ID, ...held, changed: false, ...result },
		},
		{
			name: 'wordpress',
			when: 'Pulling the rules from WordPress failed',
			body: {
				id: EXAMPLE_ID,
				error: 'wordpress',
				message: 'WordPress answered 503 (wpdoctor_rules_unavailable) to the rules request.',
			},
		},
		{
			name: 'storage',
			when: 'Storing the rules failed',
			body: { id: EXAMPLE_ID, error: 'storage', message: 'The rules could not be written to storage.' },
		},
	];
	return {
		syncPath: { default: SYNC_PATH, max: SYNC_PATH_MAX, valid: VALID_SYNC_PATHS, invalid: INVALID_SYNC_PATHS },
		event: EVENT,
		id: EXAMPLE_ID,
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
				name: 'accepted',
				when: 'The signature is valid and the body a notify: the frontend syncs after the answer, then reports',
				status: ACCEPTED,
				body: { id: EXAMPLE_ID },
			},
			{
				name: 'request',
				when: "The signature is valid, but the body isn't a notify",
				status: ERRORS.request,
				body: {
					error: 'request',
					message:
						'The notify\'s body isn\'t {"event":"redirects.changed","id":"…"} with an ID of 32 lowercase hex digits.',
				},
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
				when: 'The frontend has no usable WordPress address to pull the rules from and report to',
				status: ERRORS.wordpress,
				body: {
					error: 'wordpress',
					message:
						"This site has no WordPress address to pull the rules from: set the server environment variable WPDOCTOR_WORDPRESS_URL, or the integration's wordpressUrl option.",
				},
			},
		],
		report: {
			route: REPORT_ROUTE,
			wait: REPORT_WAIT,
			wordpress: WORDPRESS,
			requests: reports.map(({ name, when, body }) => ({ name, when, ...reportRequest(body) })),
			answers: REPORT_ANSWERS,
		},
	};
}

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const isRuleIds = (ids) =>
	Array.isArray(ids) && ids.every((id, i) => Number.isInteger(id) && id > 0 && (i === 0 || id > ids[i - 1]));
const sameKeys = (value, keys) => JSON.stringify(Object.keys(value).sort()) === JSON.stringify([...keys].sort());

/**
 * Problems with a sync's result: the rules a frontend now holds. Empty when there are none.
 *
 * @param {Record<string, unknown>} result
 * @returns {string[]}
 */
function resultProblems(result) {
	if (!sameKeys(result, SUCCESS_FIELDS)) {
		return [`a result's fields are ${Object.keys(result).join(', ')}; expected ${SUCCESS_FIELDS.join(', ')}`];
	}
	const problems = [];
	if (typeof result.version !== 'string' || !VERSION.test(result.version)) {
		problems.push(`version ${JSON.stringify(result.version)} is not 64 lowercase hex digits`);
	}
	if (!Number.isInteger(result.count) || result.count < 0) {
		problems.push(`count ${JSON.stringify(result.count)} is not a whole number`);
	}
	if (typeof result.changed !== 'boolean') {
		problems.push(`changed ${JSON.stringify(result.changed)} is not a boolean`);
	}
	if (!isRuleIds(result.uncompilable)) {
		problems.push('uncompilable is not a list of rule IDs in ascending order, without repeats');
	}
	const slash = result.trailingSlash;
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

/** Problems with a failure's `error` and `message`, given the codes it may have and its fields. */
function failureProblems(body, codes, fields, where) {
	if (!codes.includes(body.error)) {
		return [`error ${JSON.stringify(body.error)} is not one of ${codes.join(', ')}`];
	}
	const problems = [];
	if (!sameKeys(body, fields)) {
		problems.push(`${where}'s fields are ${Object.keys(body).join(', ')}; expected ${fields.join(', ')}`);
	}
	if (typeof body.message !== 'string' || body.message === '') {
		problems.push('message is not a non-empty string');
	}
	return problems;
}

/**
 * Problems with one answer to a notify: its status and body. Empty when there are none.
 *
 * @param {{ status: unknown, body: unknown }} answer
 * @param {string} [id] The ID of the notify it answers.
 * @returns {string[]}
 */
export function answerProblems({ status, body }, id = EXAMPLE_ID) {
	if (!isObject(body)) {
		return ['the body is not an object'];
	}
	if (status === ACCEPTED) {
		if (!sameKeys(body, ['id'])) {
			return [`a ${ACCEPTED} answer's fields are ${Object.keys(body).join(', ')}; expected id`];
		}
		return body.id === id ? [] : [`a ${ACCEPTED} answer's id ${JSON.stringify(body.id)} is not the notify's, ${id}`];
	}

	const fields = body.error === 'signature' ? ['error', 'signature', 'message'] : ['error', 'message'];
	const problems = failureProblems(body, Object.keys(ERRORS), fields, `a ${String(body.error)} answer`);
	if (Object.hasOwn(ERRORS, body.error) && status !== ERRORS[body.error]) {
		problems.push(`error ${body.error} comes with status ${ERRORS[body.error]}, not ${JSON.stringify(status)}`);
	}
	if (body.error === 'signature' && (body.signature === 'valid' || !RESULTS.includes(body.signature))) {
		problems.push(`signature ${JSON.stringify(body.signature)} is not a failed result from signing.json`);
	}
	return problems;
}

/**
 * Problems with the body of a report. Empty when there are none.
 *
 * @param {unknown} body
 * @returns {string[]}
 */
export function reportProblems(body) {
	if (!isObject(body)) {
		return ['the body is not an object'];
	}
	const problems =
		typeof body.id === 'string' && ID.test(body.id)
			? []
			: [`id ${JSON.stringify(body.id)} is not 32 lowercase hex digits`];
	if ('error' in body) {
		return [...problems, ...failureProblems(body, REPORT_ERRORS, ['id', 'error', 'message'], 'a failed report')];
	}
	const result = { ...body };
	delete result.id;
	return [...problems, ...resultProblems(result)];
}

/**
 * Problems with the example as a whole: each request is signed right, each answer and report is
 * valid, every kind has an example, and the results are those for payload.json's payload.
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
	if (example.event !== EVENT || typeof example.id !== 'string' || !ID.test(example.id)) {
		problems.push(`the event is not ${EVENT}, or the ID is not 32 lowercase hex digits`);
	}

	const signed = (request) =>
		verify({
			secret: example.secret,
			now: example.now,
			method: request.method,
			path: request.path,
			body: request.body,
			timestamp: request.headers?.[TIMESTAMP_HEADER] ?? null,
			signature: request.headers?.[SIGNATURE_HEADER] ?? null,
		});
	for (const request of example.requests) {
		const { name, frontend, syncPath: requestPath, ...sent } = request;
		if (syncPathProblem(requestPath) !== null) {
			problems.push(`request "${name}" has an invalid sync path`);
		}
		const expected = notifyRequest(frontend, example.secret, example.now, requestPath, example.id);
		if (JSON.stringify(sent) !== JSON.stringify(expected)) {
			problems.push(`request "${name}" is not the notify for ${frontend} at ${requestPath}`);
		}
		const result = signed(request);
		if (result !== 'valid') {
			problems.push(`request "${name}" is ${result}, not valid`);
		}
	}

	for (const answer of example.answers) {
		problems.push(...answerProblems(answer, example.id).map((problem) => `answer "${answer.name}": ${problem}`));
	}
	const names = example.answers.map((answer) => answer.name);
	const wanted = ['accepted', ...RESULTS.filter((entry) => entry !== 'valid'), ...Object.keys(ERRORS)];
	for (const name of wanted.filter((entry) => entry !== 'signature')) {
		if (!names.includes(name)) {
			problems.push(`no answer named "${name}"`);
		}
	}
	if (new Set(names).size !== names.length) {
		problems.push('two answers have the same name');
	}

	const { report } = example;
	if (report.route !== REPORT_ROUTE || report.wait !== REPORT_WAIT) {
		problems.push(`the report route is not ${REPORT_ROUTE}, or its wait is not ${REPORT_WAIT}`);
	}
	const { payload } = payloadExample();
	const regexIds = new Set(payload.rules.filter((rule) => rule.regex).map((rule) => rule.id));
	const ruleIds = new Set(payload.rules.map((rule) => rule.id));
	for (const request of report.requests) {
		const { name, ...sent } = request;
		delete sent.when;
		let body;
		try {
			body = JSON.parse(request.body);
		} catch {
			problems.push(`report "${name}" is not JSON`);
			continue;
		}
		problems.push(...reportProblems(body).map((problem) => `report "${name}": ${problem}`));
		if (JSON.stringify(sent) !== JSON.stringify(reportRequest(body, report.wordpress, example.secret, example.now))) {
			problems.push(`report "${name}" is not the report to ${report.wordpress}`);
		}
		const result = signed(request);
		if (result !== 'valid') {
			problems.push(`report "${name}" is ${result}, not valid`);
		}
		if (body.id !== example.id) {
			problems.push(`report "${name}" is not for the example's notify`);
		}
		if (!('error' in body)) {
			if (body.version !== payload.version || body.count !== payload.rules.length) {
				problems.push(`report "${name}" is not for payload.json's version and rule count`);
			}
			if (Array.isArray(body.uncompilable) && !body.uncompilable.every((id) => regexIds.has(id))) {
				problems.push(`report "${name}" lists an uncompilable ID that isn't a regex rule in payload.json`);
			}
			const unreachable = body.trailingSlash?.unreachable;
			if (Array.isArray(unreachable) && !unreachable.every((id) => ruleIds.has(id))) {
				problems.push(`report "${name}" lists an unreachable ID that isn't a rule in payload.json`);
			}
		}
	}
	const reportNames = report.requests.map((request) => request.name);
	for (const name of ['synced', 'unchanged', ...REPORT_ERRORS]) {
		if (!reportNames.includes(name)) {
			problems.push(`no report named "${name}"`);
		}
	}
	const answerNames = report.answers.map((answer) => answer.name);
	for (const name of REPORT_ANSWERS.map((answer) => answer.name)) {
		if (!answerNames.includes(name)) {
			problems.push(`no answer to a report named "${name}"`);
		}
	}
	if (new Set(reportNames).size !== reportNames.length || new Set(answerNames).size !== answerNames.length) {
		problems.push('two reports, or two answers to a report, have the same name');
	}
	return problems;
}

/**
 * contract/notify.json: the sync path's rules with one example per line, the fixed parts, one
 * request and one answer per line, then the report's fixed parts, one report and one answer to a
 * report per line.
 *
 * @returns {string}
 */
export function notifyContract() {
	const { syncPath, requests, answers, report, ...fixed } = notifyExample();
	const lines = (items, indent) => items.map((item) => `${indent}${JSON.stringify(item)}`).join(',\n');
	const list = (name, items, indent = '  ') =>
		`${indent}${JSON.stringify(name)}: [\n${lines(items, `${indent}  `)}\n${indent}]`;
	const paths = [
		`    "default": ${JSON.stringify(syncPath.default)}`,
		`    "max": ${JSON.stringify(syncPath.max)}`,
		`    "valid": [\n${lines(syncPath.valid, '      ')}\n    ]`,
		`    "invalid": [\n${lines(syncPath.invalid, '      ')}\n    ]`,
	];
	const fields = (object, indent) =>
		Object.entries(object).map(([name, value]) => `${indent}${JSON.stringify(name)}: ${JSON.stringify(value)}`);
	const { requests: reports, answers: reportAnswers, ...reportFixed } = report;
	const reportPart = [
		...fields(reportFixed, '    '),
		list('requests', reports, '    '),
		list('answers', reportAnswers, '    '),
	];
	return `{\n${[
		`  "syncPath": {\n${paths.join(',\n')}\n  }`,
		...fields(fixed, '  '),
		list('requests', requests),
		list('answers', answers),
		`  "report": {\n${reportPart.join(',\n')}\n  }`,
	].join(',\n')}\n}\n`;
}
