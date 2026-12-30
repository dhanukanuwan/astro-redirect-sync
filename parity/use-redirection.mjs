// Picks the Redirection release (and code tree) that wp-env installs, by writing
// .wp-env.override.json. Restart wp-env afterwards (pnpm wp-env start).
//
//   pnpm parity:redirection 5.9.0              that release
//   pnpm parity:redirection 5.10.1 --refactor  with REDIRECTION_REFACTOR set
//   pnpm parity:redirection latest             the newest release on wordpress.org
//   pnpm parity:redirection --reset            back to .wp-env.json's release
//
// An override you wrote yourself is not replaced unless you add --force. --reset
// removes .wp-env.override.json, whoever wrote it.
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { redirectionOverride } from './lib/wp-env-override.mjs';

const root = new URL('../', import.meta.url);
const overrideFile = new URL('.wp-env.override.json', root);
const args = process.argv.slice(2);

if (args.includes('--reset')) {
	rmSync(overrideFile, { force: true });
	console.log('use-redirection: removed .wp-env.override.json');
	process.exit(0);
}

const version = args.find((arg) => !arg.startsWith('--'));
if (!version) {
	console.error('Usage: pnpm parity:redirection <version|latest> [--refactor] [--force] | --reset');
	process.exit(2);
}
if (existsSync(overrideFile) && !args.includes('--force')) {
	console.error('use-redirection: .wp-env.override.json exists; add --force to replace it.');
	process.exit(2);
}

const base = JSON.parse(readFileSync(new URL('.wp-env.json', root), 'utf8'));
let override;
try {
	override = redirectionOverride(base, { version, refactor: args.includes('--refactor') });
} catch (error) {
	console.error(`use-redirection: ${error.message}`);
	process.exit(2);
}
writeFileSync(overrideFile, `${JSON.stringify(override, null, '\t')}\n`);
console.log(
	`use-redirection: Redirection ${version}${args.includes('--refactor') ? ' with REDIRECTION_REFACTOR' : ''}; restart wp-env.`,
);
