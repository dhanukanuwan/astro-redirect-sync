/**
 * The module behind `redis()`: Redis through `redis` (node-redis), with the URL read from the
 * environment.
 */
import { createClient } from 'redis';
import { redis } from '@wpdoctor/astro-redirect-sync-core';
import type { StorageFactory } from '../descriptor.js';

export interface RedisConfig {
	urlEnv: string;
	keyPrefix: string;
}

/** How long the first connection may take before the store is used anyway. */
export const CONNECT_WAIT = 3000;

const createRedis: StorageFactory<RedisConfig> = async ({ urlEnv, keyPrefix }, { env }) => {
	const url = env(urlEnv);
	if (url === undefined || url === '') {
		throw new Error(
			`The environment variable ${urlEnv} isn't set, so redis() can't reach Redis. Set it to the database's URL, or name another variable with redis({ urlEnv }).`,
		);
	}
	// Commands fail at once while Redis can't be reached, rather than wait for it: the runtime then
	// keeps the rules it has, or asks WordPress.
	const client = createClient({ url, disableOfflineQueue: true });
	// Failed commands reject, and the runtime reports them. Without a listener, node-redis would
	// end the process on a lost connection.
	client.on('error', () => undefined);
	// The client keeps trying to connect. Wait a little for the first connection, so the first
	// request finds it ready; past that, the store is used and fails until Redis answers.
	let timer: ReturnType<typeof setTimeout> | undefined;
	await Promise.race([
		client.connect().then(
			() => undefined,
			() => undefined,
		),
		new Promise((resolve) => {
			timer = setTimeout(resolve, CONNECT_WAIT);
		}),
	]);
	clearTimeout(timer);
	return redis(client, { keyPrefix });
};

export default createRedis;
