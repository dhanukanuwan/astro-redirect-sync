# Astro Headless Bridge

Astro integrations for sites that use WordPress as a headless CMS with an Astro frontend. Published
by [WPDoctor](https://wpdoctor.se/).

**Status:** in development. Nothing is released yet.

| Package                                                         | What it is                                                       |
| --------------------------------------------------------------- | ---------------------------------------------------------------- |
| [`@wpdoctor/astro-redirect-sync`](packages/astro-redirect-sync) | Applies the Redirection plugin's rules in Astro middleware       |
| [`@wpdoctor/astro-wp-core`](packages/astro-wp-core)             | Shared core: request signing, WordPress client, storage adapters |

Both are released on npm. They work with the WordPress plugin **WPDoctor Redirection Sync for Astro**,
which lives in its own repository,
[wpdoctor-redirection-sync-for-astro](https://github.com/dhanukanuwan/wpdoctor-redirection-sync-for-astro),
and is released there on GitHub.

Together they sync redirects: editors keep managing redirects in the Redirection plugin, and the
Astro frontend applies them within about a minute of every change. The plugin does only that, and
needs Redirection.

Documentation: [wpdoctor.se](https://wpdoctor.se/).

## Development

The packages run on Node 22.23.4 or later (Astro 7's minimum), and CI tests them on Node 22, 24 and 26. To work on them you need Node 24 (`nvm use`), pnpm (`corepack enable`, or `npx pnpm@12`), PHP 8.3 or later with
Composer, and Docker for the local WordPress that the parity harness runs in and the Redis that the
storage adapters are tested against.

```sh
pnpm install        # also points git at the hooks in .githooks
composer install    # PHP tools for the parity harness's PHP side
pnpm build          # first: the packages import each other through their builds
pnpm typecheck      # TypeScript, sources and tests
pnpm lint           # ESLint and Prettier; `pnpm format` fixes formatting
pnpm test           # Vitest, failing under 90% line or branch coverage; builds the integration's fixture sites with the built packages
pnpm test:services  # the storage adapters against Redis and Upstash's REST API: needs REDIS_URL, UPSTASH_URL, UPSTASH_TOKEN
sh scripts/test-services.sh # starts both in Docker, runs pnpm test:services, removes them
pnpm check:packages # publint and Are the Types Wrong on the packed packages
pnpm lint:php       # WordPress Coding Standards and PHPCompatibilityWP (phpcs), on parity/php and e2e/wordpress
pnpm stan           # PHPStan, level 8, on parity/php and e2e/wordpress
pnpm wp-env start   # WordPress on http://localhost:8890 (admin / password), with Redirection
pnpm smoke:packages # the packed packages in a minimal Astro 7 site with the integration (fixtures/astro-smoke)
pnpm parity         # Redirection's answers against the matcher's, in wp-env (parity/)
pnpm e2e node       # the e2e suite: examples/astro-node against WordPress with the plugin, in wp-env (e2e/)
pnpm e2e cloudflare # the same with examples/astro-cloudflare, in workerd through astro preview
pnpm e2e:plugin     # gets the WordPress plugin for the e2e suite again (pnpm e2e gets it once)
pnpm astro-add      # astro add in a fresh site, with the packed packages from Verdaccio in Docker
pnpm bench          # the synthetic benchmark: rule set size, load and match times (benchmark/)
pnpm contract:check # contract/ is up to date with the corpus, the signing reference and the payload and notify examples
pnpm contract:update # rewrites contract/signing.json, contract/payload.json and contract/notify.json
pnpm check          # everything above that needs no Docker, in order
pnpm check:full     # pnpm check, then with Docker: the storage services, parity in wp-env, the e2e suite, and astro add
```

[CONTRIBUTING.md](CONTRIBUTING.md) has the definition of done that these checks enforce.

The packages are built with TypeScript 7 (`tsc`, from `@typescript/native`). ESLint's typed rules
need TypeScript 6's API, so TypeScript 6 is installed as `typescript`, as
[typescript-eslint recommends](https://typescript-eslint.io/users/dependency-versions/).

The PHP tools are Composer dev dependencies at the root; their settings are in `phpcs.xml.dist`
and `phpstan.neon.dist`. They check the PHP side of the parity harness in `parity/php`. PHPStan has
no baseline: fix what it finds rather than recording it.

wp-env runs on port 8890, so it can run next to the plugin repository's wp-env on 8888.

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

### e2e suite

`pnpm e2e <site>` runs an example site in `examples/` against a real WordPress with Redirection and
the WPDoctor plugin (`e2e/run.mjs`). It changes rules through Redirection's REST API, as its admin
screen does, and checks that the site follows: a rule created, edited and deleted, a rule for a path
the site excludes, and the plugin's record of each sync. With Workers KV it also checks an isolate
that sees the new version key before its rules: it keeps the rules it has until they arrive. The
suite writes to KV through Miniflare's Local Explorer for that. The site must follow within 5 seconds of
WordPress's answer, since the notify is sent at the end of that request. WordPress must log
nothing.

| Site         | Example                                                  | Store            |
| ------------ | -------------------------------------------------------- | ---------------- |
| `node`       | [`examples/astro-node`](examples/astro-node)             | `memory()`       |
| `cloudflare` | [`examples/astro-cloudflare`](examples/astro-cloudflare) | `cloudflareKV()` |

The suite's WordPress is a wp-env of its own (`.wp-env.e2e.json`, http://localhost:8892), so it can
run next to parity's. Each run resets its database. The plugin comes from its repository
(`scripts/e2e-plugin.sh`): the zip of its latest release, or, while it has none, a zip built from
its `main` branch. That needs read access to the repository through `gh`, and Composer for the
build. `E2E_PLUGIN_ZIP=<zip>` or `E2E_PLUGIN_SOURCE=<checkout>` uses another, such as a branch of
the plugin, and `E2E_PLUGIN_BRANCH=<branch>` builds the zip from that branch of its repository when
it has one. In CI the `CROSS_REPO_READ_TOKEN` secret gives the access while the repositories are
private, and a pull request sets `E2E_PLUGIN_BRANCH` to its own branch. So for a change to the
contract, give the plugin's side a branch of the same name: this repository's e2e runs against it
before it is merged.

WordPress reaches the example site at a `*.localhost` address (`http://node.localhost:4321`,
`http://cloudflare.localhost:4322`), since
the plugin sends plain http only to local hosts. Inside Docker such a host is the container itself,
so the suite's mu-plugin (`e2e/wordpress/frontends.php`) sends those requests to the machine that
runs Docker.

### astro add

`pnpm astro-add` (`scripts/astro-add.sh`) checks that `astro add @wpdoctor/astro-redirect-sync`
installs and configures the package, before anything is on npm. It starts Verdaccio in a throwaway
container, publishes the packed packages to it, makes a fresh Astro site with npm from that
registry, and runs `astro add node @wpdoctor/astro-redirect-sync --yes` there. Then it checks that
both packages are installed and that `astro.config.mjs` has the adapter and the integration, builds
the site, and serves it: without `WPDOCTOR_WORDPRESS_URL` the sync route says to set it, and with it
a notify pulls the rules and the site redirects. `astro add` writes the integration with no
options, as `wpdoctorredirectSync()`, the name Astro makes from the package's.

### Benchmark

`pnpm bench` measures, on invented rule sets of 1,000, 5,000 and 10,000 rules, the payload's size
raw and gzipped, the time a site takes to check and index the rules, and the time to match a
request (p50 and p99). It checks every answer before it times anything. CI runs it and puts the
figures in the job summary, without failing on them; `pnpm check` runs a quick version. See
[benchmark/README.md](benchmark/README.md).

### Contract with the plugin

`contract/` holds the test data the WordPress plugin is held to: the parity corpus
(`corpus.json`), the rules Redirection resolves from it on the pinned release (`rules.json`), and
the request signature's test vectors (`signing.json`), an example of the rules endpoint's
answer with the Redirection rows it comes from (`payload.json`), and an example of the plugin's
notify with each answer a frontend can give (`notify.json`).
The plugin repository keeps a copy and fails its CI when the copy differs from `main` here.
`pnpm contract:check` checks the files without WordPress, and `pnpm parity` checks `rules.json`
against Redirection whenever it runs the built-in corpus on the pinned release. After changing the
corpus or the pin, rewrite them with `pnpm parity --update-contract`. The signing vectors are built
by `parity/lib/signing.mjs`, and the examples by `parity/lib/payload.mjs` and
`parity/lib/notify.mjs`; after changing any of them, run `pnpm contract:update`. The core
package's `sign()` and `verify()` are tested against `signing.json` too. See
[contract/README.md](contract/README.md).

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

The Release workflow (`.github/workflows/release.yml`) runs on every push to `main`. While
changesets are waiting, it keeps a "Version packages" pull request up to date, with the new
versions and changelogs, and runs CI on it. Merging that pull request releases:
`scripts/release-packages.sh` publishes each package whose version isn't on npm yet, the core
first, with provenance through npm trusted publishing (no npm token is stored), and tags each
`<name>@<version>`, such as `@wpdoctor/astro-redirect-sync@0.1.0`. There are no GitHub releases
here: the plugin repository's are the only ones users see. Only a run on `main` publishes.

For a dry run, push to a branch under `release-dry-run/`, or run the workflow by hand: it applies
the waiting changesets without committing them, runs `npm publish --dry-run` (the versions and each
tarball's contents) and prints the tags it would push. `sh scripts/release-packages.sh --dry-run`
does the same locally, after `pnpm version-packages` and `pnpm build`.

The plugin is versioned and released in its own repository.

## Licence

GPL-3.0-or-later. Copyright (C) 2026 Dhanuka Gunarathna. See [LICENSE](LICENSE).
