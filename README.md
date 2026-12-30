# Astro Headless Bridge

A WordPress plugin and Astro integrations for sites that use WordPress as a headless CMS with an
Astro frontend. Published by [WPDoctor](https://wpdoctor.se/).

**Status:** in development. Nothing is released yet.

| Package                                                                                | What it is                                                       | Where it's released                                        |
| -------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ---------------------------------------------------------- |
| [`wordpress/wpdoctor-astro-headless-bridge`](wordpress/wpdoctor-astro-headless-bridge) | **WPDoctor Astro Headless Bridge**, the WordPress plugin         | GitHub releases, with updates from the WordPress dashboard |
| [`@wpdoctor/astro-redirect-sync`](packages/astro-redirect-sync)                        | Applies the Redirection plugin's rules in Astro middleware       | npm                                                        |
| [`@wpdoctor/astro-wp-core`](packages/astro-wp-core)                                    | Shared core: request signing, WordPress client, storage adapters | npm                                                        |

The first feature is **redirect sync**: editors keep managing redirects in the Redirection plugin,
and the Astro frontend applies them within about a minute of every change.

Documentation: [wpdoctor.se](https://wpdoctor.se/).

## Development

You need Node 24 (`nvm use`), pnpm (`corepack enable`, or `npx pnpm@12`), PHP 8.3 or later, and
Docker for the local WordPress.

```sh
pnpm install        # also points git at the hooks in .githooks
composer install -d wordpress/wpdoctor-astro-headless-bridge  # PHP tools
pnpm typecheck      # TypeScript, sources and tests
pnpm lint           # ESLint and Prettier; `pnpm format` fixes formatting
pnpm build
pnpm test           # Vitest, failing under 90% line or branch coverage
pnpm check:packages # publint and Are the Types Wrong on the packed packages
pnpm lint:php       # WordPress Coding Standards and PHPCompatibilityWP (phpcs)
pnpm stan           # PHPStan, level 8
pnpm test:php       # PHPUnit, unit suite (no WordPress needed)
pnpm wp-env start   # WordPress on http://localhost:8888 (admin / password), with Redirection
pnpm test:php:integration  # PHPUnit, integration suite, in wp-env
pnpm smoke:plugin   # the plugin smoke test, in wp-env
pnpm smoke:packages # the packed packages in a minimal Astro 7 site (fixtures/astro-smoke)
pnpm parity         # Redirection's answers against the matcher's, in wp-env (parity/)
pnpm check          # everything above that needs no Docker, in order
pnpm check:full     # pnpm check, then wp-env: integration suite, plugin smoke test, parity
```

[CONTRIBUTING.md](CONTRIBUTING.md) has the definition of done that these checks enforce.

The packages are built with TypeScript 7 (`tsc`, from `@typescript/native`). ESLint's typed rules
need TypeScript 6's API, so TypeScript 6 is installed as `typescript`, as
[typescript-eslint recommends](https://typescript-eslint.io/users/dependency-versions/).

The PHP tools are Composer dev dependencies of the plugin; their settings are in its
`phpcs.xml.dist` and `phpstan.neon.dist`. Both also check the PHP side of the parity harness in
`parity/php`. PHPStan has no baseline: fix what it finds rather than recording it.

PHPUnit has two suites, each with its own configuration file:

- `unit` (`phpunit.xml.dist`): plain PHPUnit, no WordPress. It runs anywhere.
- `integration` (`phpunit.integration.xml.dist`): the WordPress test library that wp-env provides.
  The tests use their own table prefix, so the local site's content is left alone.

`pnpm smoke:plugin` activates the plugin with Redirection active and inactive. Each time it loads the
front page, the admin screens and the REST routes, then it deactivates and uninstalls the plugin. It
fails if `wp-content/debug.log` holds anything, or if Plugin Check reports an error. Plugin Check
runs on the files that ship: it skips the paths in the plugin's `.distignore`, and the one check
that applies only to plugins hosted on wordpress.org. The script lists the admin screens and REST
routes to load; add each new one there. To run it on another PHP version, start wp-env with
`WP_ENV_PHP_VERSION`, for example `WP_ENV_PHP_VERSION=8.6 pnpm wp-env start`.

`pnpm parity` builds the matcher, then runs Redirection itself in wp-env on a synthetic corpus of
rule sets and request URLs (`parity/corpus.mjs`), and compares its answer for each URL with the
matcher's. Any difference fails it, and the list is written to `parity/out/differences.json`. It
also fails if the PHP side answers fewer rule sets or URLs than the corpus holds, so a PHP run that
stopped early can't pass. CI runs it on every pull request and uploads the list when it fails.

CI runs parity against the current Redirection release and the newest release of the previous
minor, and against the current release's refactored code tree (`REDIRECTION_REFACTOR`) as well.
The matcher follows the current release. Where an older release answers differently on purpose,
because Redirection has fixed something since, the difference is listed in
`parity/lib/known-differences.mjs` with the releases it applies to, and only other differences
fail. To run another release locally:

```sh
pnpm parity:redirection 5.9.0            # or `5.10.1 --refactor`, or `latest`
pnpm wp-env start && pnpm parity
pnpm parity:redirection --reset && pnpm wp-env start
```

A weekly workflow (`.github/workflows/parity-weekly.yml`, also run by hand from the Actions tab)
runs parity against Redirection's newest release on wordpress.org, on both code trees. When it
fails, it opens an issue, or comments on the one already open. When the newest release is newer than
the one `.wp-env.json` pins, the run carries a warning: move the pins in `.wp-env.json` and the CI
matrix once parity passes on it. `node parity/latest-redirection.mjs` prints the newest release.

`pnpm parity:redirection` writes `.wp-env.override.json`. It won't replace one you wrote yourself
unless you add `--force`, but `--reset` removes the file whoever wrote it.

To check a site's own rules, export them to a corpus file with the shape `parity/corpus.mjs` builds
(`{ "sets": [{ "rules": [...] }], "urls": [...] }`, each rule with all four flags) and run:

```sh
pnpm parity --corpus /path/to/corpus.json --out /path/to/results
```

`--out` keeps the corpus copy, Redirection's answers and the differences out of `parity/out`. wp-env
only sees the repository's `parity` folder, so the PHP side reads a temporary copy there, which is
removed when it is done. A file with the wrong shape is refused before anything runs.

### Leak check

A pre-commit hook, a commit-message hook and CI check every change against a private list of
forbidden text. The list is not in the repository: the hooks read
`~/.config/wpdoctor/leak-patterns.txt`, and CI reads the `LEAK_PATTERNS` secret. Without the list,
set `LEAK_CHECK_SKIP=1` to skip the local hooks; CI still runs the check. All fixtures and examples
use invented domains and paths, such as `example.com`.

### Releases

Versions and changelogs are managed with [changesets](https://github.com/changesets/changesets).
Add one with every change that users will notice:

```sh
pnpm changeset
```

The plugin is a private workspace package, so changesets versions and tags it
(`wpdoctor-astro-headless-bridge@x.y.z`) without publishing it to npm. `pnpm version-packages` also copies
its version into the plugin header.

## Licence

GPL-3.0-or-later. Copyright (C) 2026 Dhanuka Gunarathna. See [LICENSE](LICENSE).
