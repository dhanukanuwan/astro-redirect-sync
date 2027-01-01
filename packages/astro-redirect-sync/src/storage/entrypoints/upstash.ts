/**
 * The module behind `upstash()`: Upstash Redis over HTTP, through `@upstash/redis`, with the URL
 * and token read from the environment.
 */
import { Redis } from '@upstash/redis';
import { redis } from '@wpdoctor/astro-redirect-sync-core';
import type { StorageContext, StorageFactory } from '../descriptor.js';

export interface UpstashConfig {
	urlEnv?: string;
	tokenEnv?: string;
	keyPrefix: string;
}

/** The variable's value, from the one named or else the first default that is set. */
function variable(
	env: StorageContext['env'],
	named: string | undefined,
	defaults: string[],
): [string, string | undefined] {
	if (named !== undefined) {
		const value = env(named);
		return [named, value === '' ? undefined : value];
	}
	const found = defaults.find((name) => (env(name) ?? '') !== '');
	return [defaults.join(' or '), found === undefined ? undefined : env(found)];
}

const createUpstash: StorageFactory<UpstashConfig> = ({ urlEnv, tokenEnv, keyPrefix }, { env }) => {
	const [urlName, url] = variable(env, urlEnv, ['UPSTASH_REDIS_REST_URL', 'KV_REST_API_URL']);
	const [tokenName, token] = variable(env, tokenEnv, ['UPSTASH_REDIS_REST_TOKEN', 'KV_REST_API_TOKEN']);
	const missing = [url === undefined ? urlName : [], token === undefined ? tokenName : []].flat();
	if (url === undefined || token === undefined) {
		throw new Error(
			`upstash() can't reach Upstash: ${missing.join(' and ')} ${missing.length === 1 ? "isn't" : "aren't"} set. Set them from the database's REST API details, or name other variables with upstash({ urlEnv, tokenEnv }).`,
		);
	}
	// Values come back as they were stored, not parsed as JSON; no telemetry headers.
	const client = new Redis({ url, token, automaticDeserialization: false, enableTelemetry: false });
	return redis(client, { keyPrefix });
};

export default createUpstash;
