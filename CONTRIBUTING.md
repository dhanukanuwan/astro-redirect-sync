# Contributing

Thank you for helping. This file says how to set up the repository, how changes are made, and when
a change is done.

To report a bug or a security issue, or to ask for a feature, see the README's section
[Report a bug, a security issue or a feature request](README.md#report-a-bug-a-security-issue-or-a-feature-request).
Security issues are reported privately, as [SECURITY.md](SECURITY.md) says, never in a public issue.

The WordPress plugin that these packages work with lives in
[wpdoctor-redirection-sync-for-astro](https://github.com/dhanukanuwan/wpdoctor-redirection-sync-for-astro). A
change to what the two sides exchange, such as the rules payload or the request signature, needs a
pull request in each repository.

## Setup

You need Node 24 (`nvm use`; the packages themselves run on Node 22.23.4 or later), pnpm (`corepack enable`), PHP 8.3 or later with Composer, and Docker
for the local WordPress that the parity harness runs in, and for the Redis the storage adapters are
tested against.

```sh
pnpm install
composer install
pnpm wp-env start   # WordPress on http://localhost:8890 (admin / password), with Redirection
```

[docs/development.md](docs/development.md) lists every command, and
[docs/how-it-works.md](docs/how-it-works.md) describes how the packages work inside.

`@wpdoctor/astro-redirect-sync` imports `@wpdoctor/astro-redirect-sync-core` through its build, so run
`pnpm build` after changing the core and before type-checking or linting (`pnpm check` does). The
tests run on the core's source, so they don't need it.

## Branches and pull requests

- One task, one branch, one pull request. Never push to `main`.
- Pull requests are squash-merged once every CI job is green. Never merge on red.
- Commit messages say what changed and why, in plain words. No co-author or "Generated with"
  trailers.
- Merging the "Version packages" pull request publishes the packages to npm (see
  [Releases](docs/development.md#releases)). Leave it open until the release is meant to go out.

## Definition of done

A change is done when all of these hold. If any of them is red, the change isn't done, even if its
own feature works.

1. **`pnpm check` passes.** It runs everything that needs no Docker, in this order:
   - the leak check, on the working tree and on the staged changes
   - the package build, which typed linting and TypeScript read
   - ESLint and Prettier, then TypeScript
   - PHP_CodeSniffer with WPCS and PHPCompatibilityWP, then PHPStan, on the parity harness's PHP
   - Vitest with its coverage thresholds. It also builds the integration's fixture sites
     (`packages/astro-redirect-sync/test/fixtures`) with the built packages, and serves them.
   - the contract check: `contract/` is up to date with the parity corpus and the signing vectors
   - the package build, `publint`, and Are the Types Wrong
   - the package smoke test: the packed packages install into a minimal Astro 7 site with the Node
     adapter and the integration, which builds and answers a page, a redirect and the sync route
   - a quick run of the benchmark, which checks the matcher's answers on a synthetic rule set
2. **`pnpm check:full` passes.** It runs `pnpm check`, then, with Docker:
   - the storage adapters' contract suite against real services (`sh scripts/test-services.sh`):
     `redis()` with node-redis and ioredis against Redis, and with Upstash's REST client against
     serverless-redis-http. The containers are removed afterwards.
   - the parity harness in wp-env: **0 differences** between Redirection and the TypeScript
     matcher, and `contract/rules.json` equal to what Redirection resolved.
   - the e2e suite (`pnpm e2e node`, `pnpm e2e cloudflare`): each example site against WordPress
     with Redirection and the WPDoctor plugin, in a wp-env of its own. It reads the plugin's
     repository through `gh`.
   - `astro add` in a fresh site, with the packages from a local registry (`pnpm astro-add`).
3. **CI is green** on the pull request. CI runs the tests and the package smoke test on Node 22, 24 and 26, the storage
   suite against Redis and serverless-redis-http service containers, parity, the e2e suite,
   `astro add`, and the benchmark, whose figures only inform.
4. **Tests cover the change.** Every new behavior has a test. No skipped or focused tests, and no
   PHPStan baseline. A `phpcs:ignore`, `@ts-expect-error` or `eslint-disable` carries a comment
   that says why.
5. **A changeset** (`pnpm changeset`) is added when users will notice the change.
6. **Docs follow the code.** What users see or set up (an option, a message, a step) is updated in
   the package's README, with its fix in Troubleshooting if it is an error. Internals go in
   `docs/how-it-works.md`, and tooling in `docs/development.md`.
7. **The leak check is clean.** All fixtures and examples use invented data, such as `example.com`.

## The leak check

A pre-commit hook, a commit-message hook and CI check every change against a private list of
forbidden text. Without the list, set `LEAK_CHECK_SKIP=1` to skip the local hooks; CI still runs
the check. See [Leak check](docs/development.md#leak-check).
