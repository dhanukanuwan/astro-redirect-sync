// Builds a .wp-env.override.json that swaps the Redirection release in .wp-env.json, and
// can turn on its refactored code tree (REDIRECTION_REFACTOR, Redirection 5.10 and later).
// The parity CI job writes one for each cell of its matrix.

const REDIRECTION_ZIP = /^https:\/\/downloads\.wordpress\.org\/plugin\/redirection(\.[^/]+)?\.zip$/;

/**
 * The download URL of a Redirection release on wordpress.org.
 *
 * @param {string} version A release such as `5.10.1`, or `latest`.
 * @returns {string}
 */
export function redirectionZip(version) {
	if (version === 'latest') {
		return 'https://downloads.wordpress.org/plugin/redirection.zip';
	}
	if (!/^\d+\.\d+(\.\d+)?$/.test(version)) {
		throw new Error(`"${version}" is not a Redirection release such as 5.10.1, or latest.`);
	}
	return `https://downloads.wordpress.org/plugin/redirection.${version}.zip`;
}

/**
 * The override for one Redirection release and code tree.
 *
 * wp-env replaces the whole plugins list with the override's, so every other plugin in the
 * base config is kept as it is.
 *
 * @param {{ plugins?: string[], config?: Record<string, unknown> }} base The parsed .wp-env.json.
 * @param {{ version: string, refactor?: boolean }} options
 * @returns {{ plugins: string[], config: Record<string, unknown> }}
 */
export function redirectionOverride(base, { version, refactor = false }) {
	const plugins = base.plugins ?? [];
	if (!plugins.some((plugin) => REDIRECTION_ZIP.test(plugin))) {
		throw new Error('.wp-env.json does not install Redirection from wordpress.org.');
	}

	const config = { ...base.config };
	if (refactor) {
		config.REDIRECTION_REFACTOR = true;
	} else {
		delete config.REDIRECTION_REFACTOR;
	}

	return {
		plugins: plugins.map((plugin) => (REDIRECTION_ZIP.test(plugin) ? redirectionZip(version) : plugin)),
		config,
	};
}
