# Contributing

Thank you for helping. This file says how to set up the repository, how changes are made, and when
a change is done.

## Setup

You need Node 24 (`nvm use`), pnpm (`corepack enable`), PHP 8.3 or later with Composer, and Docker
for the local WordPress.

```sh
pnpm install
composer install -d wordpress/wpdoctor-astro-headless-bridge
pnpm wp-env start   # WordPress on http://localhost:8888 (admin / password), with Redirection
```

The [README](README.md#development) lists every command.

## Branches and pull requests

- One task, one branch, one pull request. Never push to `main`.
- Pull requests are squash-merged once every CI job is green. Never merge on red.
- Commit messages say what changed and why, in plain words. No co-author or "Generated with"
  trailers.

## Definition of done

A change is done when all of these hold. If any of them is red, the change isn't done, even if its
own feature works.

1. **`pnpm check` passes.** It runs everything that needs no Docker, in this order:
   - the leak check, on the working tree and on the staged changes
   - ESLint and Prettier, then TypeScript
   - PHP_CodeSniffer with WPCS and PHPCompatibilityWP, then PHPStan
   - Vitest with its coverage thresholds, then PHPUnit's unit suite
   - the package build, `publint`, and Are the Types Wrong
   - the package smoke test: the packed packages install into a minimal Astro 7 site, which builds
     and answers a request
2. **`pnpm check:full` passes.** It runs `pnpm check`, then, in wp-env with Docker:
   - PHPUnit's integration suite, with the WordPress test library
   - the plugin smoke test (`pnpm smoke:plugin`): the plugin activates with Redirection active and
     inactive, its screens and routes load, it deactivates and uninstalls, `debug.log` stays empty,
     and Plugin Check reports no errors
   - the parity harness: **0 differences** between Redirection and the TypeScript matcher
3. **CI is green** on the pull request. CI runs the plugin checks on PHP 8.3 and the newest PHP.
4. **Tests cover the change.** Every new behavior has a test. No skipped or focused tests, and no
   PHPStan baseline. A `phpcs:ignore`, `@ts-expect-error` or `eslint-disable` carries a comment
   that says why.
5. **A changeset** (`pnpm changeset`) is added when users will notice the change.
6. **Docs follow the code.** A changed option, command, hook or endpoint is updated in the README.
7. **The leak check is clean.** All fixtures and examples use invented data, such as `example.com`.

## The leak check

A pre-commit hook, a commit-message hook and CI check every change against a private list of
forbidden text. Without the list, set `LEAK_CHECK_SKIP=1` to skip the local hooks; CI still runs
the check. See the [README](README.md#leak-check).
