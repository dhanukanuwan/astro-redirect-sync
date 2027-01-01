// A store of the site's own: memory, holding one version of the rules, as the sync route writes
// them. The version is the SHA-256 of the rules' JSON, which the runtime checks.
import { memory } from '@wpdoctor/astro-redirect-sync-core';

const rules = [
	{
		id: 1,
		source: '/old-page/',
		key: '/old-page',
		target: '/new-page/',
		status: 301,
		regex: false,
		ignoreCase: true,
		ignoreTrailing: true,
		query: 'exact',
	},
];

export default async function create() {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(rules)));
	const version = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
	const payload = {
		schema: 1,
		version,
		generatedAt: '2027-01-01T00:00:00Z',
		rules,
		skipped: { total: 0, byReason: { condition: 0, action: 0, code: 0, 'empty-target': 0 } },
	};
	const store = memory();
	await store.set(`redirect-sync:rules:${version}`, JSON.stringify(payload));
	await store.set('redirect-sync:version', version);
	return store;
}
