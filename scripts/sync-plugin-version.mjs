// Copies the plugin's version, set by `changeset version` in its package.json,
// into the plugin header and the WPDOCTOR_HB_VERSION constant.
// Runs as part of `pnpm version-packages`.
import { readFileSync, writeFileSync } from 'node:fs';

const dir = new URL('../wordpress/wpdoctor-headless-bridge/', import.meta.url);
const { version } = JSON.parse(readFileSync(new URL('package.json', dir), 'utf8'));
const mainFile = new URL('wpdoctor-headless-bridge.php', dir);

const before = readFileSync(mainFile, 'utf8');
const after = before
	.replace(/^( \* Version:\s+).+$/m, `$1${version}`)
	.replace(/(define\( 'WPDOCTOR_HB_VERSION', ')[^']+(' \);)/, `$1${version}$2`);

if (!after.includes(`Version:           ${version}`) || !after.includes(`'WPDOCTOR_HB_VERSION', '${version}'`)) {
	console.error('sync-plugin-version: could not find the Version header or the WPDOCTOR_HB_VERSION constant.');
	process.exit(1);
}

if (after !== before) {
	writeFileSync(mainFile, after);
	console.log(`sync-plugin-version: plugin set to ${version}`);
}
