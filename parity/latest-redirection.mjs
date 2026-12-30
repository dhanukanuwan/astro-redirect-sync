// Prints the newest Redirection release on wordpress.org, and says so when .wp-env.json
// (and with it the CI matrix) pins an older one.
//
//   node parity/latest-redirection.mjs
//
// In GitHub Actions it also writes `version=<release>` to the step's outputs and turns the
// note about the pin into a warning on the run. Exits 2 when wordpress.org can't be read or
// gives no release number.
import { appendFileSync, readFileSync } from 'node:fs';
import { pinnedRelease, PLUGIN_INFO_URL, releaseFromInfo } from './lib/redirection-releases.mjs';

let version;
try {
	const response = await fetch(PLUGIN_INFO_URL, { signal: AbortSignal.timeout(30_000) });
	if (!response.ok) {
		throw new Error(`wordpress.org answered ${response.status} ${response.statusText}.`);
	}
	version = releaseFromInfo(await response.json());
} catch (error) {
	console.error(`latest-redirection: ${error.message}`);
	process.exit(2);
}

console.log(version);
if (process.env.GITHUB_OUTPUT) {
	appendFileSync(process.env.GITHUB_OUTPUT, `version=${version}\n`);
}

const pinned = pinnedRelease(JSON.parse(readFileSync(new URL('../.wp-env.json', import.meta.url), 'utf8')));
if (pinned !== null && pinned !== version) {
	const note = `Redirection ${version} is out; .wp-env.json and the CI parity matrix pin ${pinned}. Move the pins once parity passes on ${version}.`;
	console.log(process.env.GITHUB_ACTIONS === 'true' ? `::warning title=New Redirection release::${note}` : note);
}
