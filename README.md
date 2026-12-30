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
pnpm wp-env start   # WordPress on http://localhost:8888 (admin / password), with Redirection
```

The packages are built with TypeScript 7 (`tsc`, from `@typescript/native`). ESLint's typed rules
need TypeScript 6's API, so TypeScript 6 is installed as `typescript`, as
[typescript-eslint recommends](https://typescript-eslint.io/users/dependency-versions/).

The PHP tools are Composer dev dependencies of the plugin; their settings are in its
`phpcs.xml.dist` and `phpstan.neon.dist`. Both also check the PHP side of the parity harness in
`parity/php`. PHPStan has no baseline: fix what it finds rather than recording it.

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
