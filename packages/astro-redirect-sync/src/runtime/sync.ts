/**
 * The sync route: where the WordPress plugin tells this site that the rules changed
 * (`contract/notify.json` in the packages repository). It checks the signature, pulls the rules
 * from WordPress, writes them to the store, and starts using them.
 */
import {
	SIGNATURE_HEADER,
	SIGNATURE_WINDOW,
	TIMESTAMP_HEADER,
	isUsableSecret,
	MIN_SECRET_LENGTH,
	verify,
	type Storage,
	type Verification,
} from '@wpdoctor/astro-redirect-sync-core';
import type { RedirectRule } from '../matcher/types.js';
import type { FetchedRules } from '../wordpress.js';
import type { Background } from './background.js';
import { RULES_PREFIX, STORAGE_TIMEOUT, VERSION_KEY, message, rulesKey, within, type RedirectStore } from './store.js';
import { unreachableRules, type TrailingSlash } from './trailing-slash.js';

/** Where the sync route answers, under the site's `base`, unless `syncPath` says otherwise. */
export const DEFAULT_SYNC_PATH = '/_wpdoctor/redirect-sync';

/** The server environment variable with the secret this site shares with WordPress. */
export const SECRET_VARIABLE = 'WPDOCTOR_SECRET';

export interface SyncOptions {
	/** The shared secret, read at runtime; undefined when it isn't set. */
	secret: () => string | undefined;
	/** Makes the store, or gives the one already made. */
	storage: () => Promise<Storage>;
	/** Fetches the rules from WordPress, in full. */
	fetchRules: () => Promise<FetchedRules>;
	/** The rules this server instance matches against: told about the rules it pulled. */
	store: RedirectStore;
	/** The site's `trailingSlash` setting. Default: `'ignore'`, Astro's own default. */
	trailingSlash?: TrailingSlash | undefined;
	/** Told what went wrong in work the answer doesn't wait for. Default: `console.warn`. */
	warn?: ((message: string) => void) | undefined;
	/** The time in milliseconds. For tests. */
	now?: (() => number) | undefined;
}

/** Answers one request to the sync route; `background` runs the cleanup after the answer. */
export type SyncHandler = (request: Request, background: Background) => Promise<Response>;

/** The 200 answer: what this site holds now. */
export interface SyncResult {
	version: string;
	count: number;
	changed: boolean;
	uncompilable: number[];
	/** The site's `trailingSlash` setting, and the rules it keeps from ever firing. */
	trailingSlash: { setting: TrailingSlash; unreachable: number[] };
}

type Failure = Exclude<Verification, 'valid'>;

/** The 401 answers' messages, as the contract's examples give them. */
const SIGNATURE_MESSAGES: Record<Failure, string> = {
	expired: `The signature is right, but it is more than ${String(SIGNATURE_WINDOW)} seconds old by this site's clock.`,
	future: `The signature is right, but it is more than ${String(SIGNATURE_WINDOW)} seconds ahead of this site's clock.`,
	'bad-signature': "The signature doesn't match: WordPress and this site have different secrets.",
	malformed: 'The signature headers are missing or malformed.',
};

function answer(status: number, body: object, headers: Record<string, string> = {}): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers },
	});
}

/** The secret's problem, for the 503 answer, or null when it can be used. */
function secretProblem(secret: string): string | null {
	if (secret === '') {
		return `This site has no ${SECRET_VARIABLE} to check the signature with.`;
	}
	if (!isUsableSecret(secret)) {
		return `This site's ${SECRET_VARIABLE} is shorter than ${String(MIN_SECRET_LENGTH)} bytes, so it isn't used: give it the secret WordPress has.`;
	}
	return null;
}

/** The most rules a log message names; the plugin's status panel lists them all. */
const NAMED_RULES = 10;

/** Where Astro sends the paths of such rules, and how to fix them, by setting. */
const UNREACHABLE_TEXT: Record<TrailingSlash, { to: string; fix: string }> = {
	always: {
		to: 'with a trailing slash',
		fix: 'Switch on "Ignore trailing slashes" in each rule, or write its source with a trailing slash. For a regex rule, end the pattern with /?$.',
	},
	never: {
		to: 'without its trailing slash',
		fix: 'Switch on "Ignore trailing slashes" in each rule, or write its source without a trailing slash. For a regex rule, end the pattern with /?$ rather than /$.',
	},
	ignore: {
		to: 'with one slash at the end',
		fix: 'Write the source of each rule with one slash at the end at most.',
	},
};

/** What the log says about rules that `trailingSlash` keeps from firing. */
export function unreachableMessage(
	rules: readonly RedirectRule[],
	unreachable: readonly number[],
	trailingSlash: TrailingSlash,
): string {
	const sources = new Map(rules.map((rule) => [rule.id, rule.source]));
	const named = unreachable
		.slice(0, NAMED_RULES)
		.map((id) => `${String(id)} (${sources.get(id) ?? '?'})`)
		.join(', ');
	const more = unreachable.length > NAMED_RULES ? ` and ${String(unreachable.length - NAMED_RULES)} more` : '';
	const one = unreachable.length === 1;
	const count = one ? '1 Redirection rule never fires' : `${String(unreachable.length)} Redirection rules never fire`;
	const { to, fix } = UNREACHABLE_TEXT[trailingSlash];
	return `${count} on this site: with trailingSlash: '${trailingSlash}', Astro redirects every path ${one ? 'it matches' : 'they match'} to the same path ${to} before the middleware runs, and ${one ? "it doesn't" : "they don't"} match that one. ${one ? 'Rule' : 'Rules'}: ${named}${more}. ${fix}`;
}

/** IDs in ascending order, each once, as the contract asks. */
function ascending(ids: readonly number[]): number[] {
	return [...new Set(ids)].sort((a, b) => a - b);
}

/**
 * Makes the sync route's handler. For a `POST` it answers, in this order:
 *
 * - 503 `no-secret` when this site has no usable secret, since nothing can be checked.
 * - 401 `signature` when the signature isn't `valid`. It covers the method, the path as requested
 *   and the body, so a request signed for another route, another site or another method fails,
 *   and one signed more than 5 minutes away fails as `expired` or `future`. A notify sent again
 *   within those 5 minutes is answered again; that is harmless, since a sync only pulls.
 * - 502 `storage` when the store can't be read, or the rules can't be written.
 * - 502 `wordpress` when WordPress can't give the rules.
 * - 200 `{ version, count, changed, uncompilable, trailingSlash }` once the rules are stored and in
 *   use. `trailingSlash.unreachable` lists the rules that never fire because Astro redirects every
 *   path they match itself (see trailing-slash.ts); they are also logged.
 *
 * Any other method gets 405. The body isn't read for anything but the signature.
 */
export function createSyncHandler(options: SyncOptions): SyncHandler {
	const warn =
		options.warn ??
		((text: string) => {
			console.warn(`[redirect-sync] ${text}`);
		});
	const now = options.now ?? (() => Date.now());
	const trailingSlash = options.trailingSlash ?? 'ignore';

	/** Deletes every version's payload but the one in use. */
	async function cleanUp(store: Storage, version: string): Promise<void> {
		try {
			// Read again: a sync that started later may have pointed the version key elsewhere.
			const current = await within(store.get(VERSION_KEY), STORAGE_TIMEOUT, 'Reading the version');
			const keep = new Set([rulesKey(version), ...(current === null ? [] : [rulesKey(current)])]);
			const keys = await within(store.list(RULES_PREFIX), STORAGE_TIMEOUT, 'Listing the stored versions');
			for (const key of keys.filter((stored) => !keep.has(stored))) {
				await within(store.delete(key), STORAGE_TIMEOUT, `Deleting ${key}`);
			}
		} catch (error) {
			warn(`Old versions of the rules couldn't be deleted from the store (${store.name}): ${message(error)}`);
		}
	}

	return async (request, background) => {
		if (request.method !== 'POST') {
			return answer(405, { error: 'method', message: 'The sync route takes POST only.' }, { allow: 'POST' });
		}

		const secret = options.secret() ?? '';
		const problem = secretProblem(secret);
		if (problem !== null) {
			return answer(503, { error: 'no-secret', message: problem });
		}

		const url = new URL(request.url);
		const verification = await verify(
			secret,
			{
				method: request.method,
				path: url.pathname + url.search,
				body: new Uint8Array(await request.arrayBuffer()),
				timestamp: request.headers.get(TIMESTAMP_HEADER),
				signature: request.headers.get(SIGNATURE_HEADER),
			},
			Math.floor(now() / 1000),
		);
		if (verification !== 'valid') {
			return answer(401, { error: 'signature', signature: verification, message: SIGNATURE_MESSAGES[verification] });
		}

		let store: Storage;
		let held: string | null;
		try {
			store = await within(options.storage(), STORAGE_TIMEOUT, 'Making the store');
			held = await within(store.get(VERSION_KEY), STORAGE_TIMEOUT, 'Reading the version');
		} catch (error) {
			return answer(502, { error: 'storage', message: `The store couldn't be read: ${message(error)}` });
		}

		let fetched: FetchedRules;
		try {
			fetched = await options.fetchRules();
		} catch (error) {
			return answer(502, {
				error: 'wordpress',
				message: `The rules couldn't be pulled from WordPress: ${message(error)}`,
			});
		}
		if (!fetched.modified) {
			return answer(502, {
				error: 'wordpress',
				message: 'WordPress answered that the rules are current, though it was asked for them in full.',
			});
		}
		const { payload } = fetched;

		// The payload first, then the version key, so a reader that sees the new version can find it.
		const changed = held !== payload.version;
		if (changed) {
			try {
				await within(
					store.set(rulesKey(payload.version), JSON.stringify(payload)),
					STORAGE_TIMEOUT,
					'Writing the rules',
				);
				await within(store.set(VERSION_KEY, payload.version), STORAGE_TIMEOUT, 'Writing the version');
			} catch (error) {
				return answer(502, {
					error: 'storage',
					message: `The rules could not be written to storage (${store.name}): ${message(error)}`,
				});
			}
		}

		const index = options.store.use(payload);
		background(cleanUp(store, payload.version));
		const unreachable = unreachableRules(payload.rules, trailingSlash);
		if (unreachable.length > 0) {
			warn(unreachableMessage(payload.rules, unreachable, trailingSlash));
		}
		const result: SyncResult = {
			version: payload.version,
			count: payload.rules.length,
			changed,
			uncompilable: ascending(index.uncompilable),
			trailingSlash: { setting: trailingSlash, unreachable },
		};
		return answer(200, result);
	};
}
