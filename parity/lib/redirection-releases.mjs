// Redirection's releases: the newest one on wordpress.org, and the one .wp-env.json pins.
// The weekly parity workflow runs the newest release and warns when the pin is behind it.

const RELEASE = /^\d+\.\d+(\.\d+)?$/;
const PINNED_ZIP = /^https:\/\/downloads\.wordpress\.org\/plugin\/redirection\.(\d+\.\d+(?:\.\d+)?)\.zip$/;

/** wordpress.org's plugin information for Redirection, without the long fields. */
export const PLUGIN_INFO_URL = (() => {
	const url = new URL('https://api.wordpress.org/plugins/info/1.2/');
	url.searchParams.set('action', 'plugin_information');
	url.searchParams.set('request[slug]', 'redirection');
	for (const field of ['sections', 'versions', 'reviews', 'banners', 'icons', 'screenshots', 'contributors']) {
		url.searchParams.set(`request[fields][${field}]`, '0');
	}
	return url.href;
})();

/**
 * The release number in wordpress.org's plugin information. Throws unless it is a plain
 * release number, so nothing else reaches a download URL or the expected-release check.
 *
 * @param {unknown} info Parsed response of PLUGIN_INFO_URL.
 * @returns {string}
 */
export function releaseFromInfo(info) {
	const version = typeof info === 'object' && info !== null ? info.version : undefined;
	if (typeof info?.slug === 'string' && info.slug !== 'redirection') {
		throw new Error(`wordpress.org answered for the plugin "${info.slug}", not redirection.`);
	}
	if (typeof version !== 'string' || !RELEASE.test(version)) {
		throw new Error(`wordpress.org gave no release number for Redirection (got ${JSON.stringify(version)}).`);
	}
	return version;
}

/**
 * The Redirection release .wp-env.json installs, or null when it installs the newest one or
 * none.
 *
 * @param {{ plugins?: unknown[] }} base Parsed .wp-env.json.
 * @returns {string | null}
 */
export function pinnedRelease(base) {
	for (const plugin of base.plugins ?? []) {
		const match = typeof plugin === 'string' ? PINNED_ZIP.exec(plugin) : null;
		if (match) {
			return match[1];
		}
	}
	return null;
}
