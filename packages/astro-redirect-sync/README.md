# @wpdoctor/astro-redirect-sync

Applies the WordPress [Redirection](https://redirection.me/) plugin's rules in a headless Astro
site, kept in sync within about a minute of every change. Published by
[WPDoctor](https://wpdoctor.se/). It works with the WordPress plugin
[WPDoctor Redirection Sync for Astro](https://github.com/dhanukanuwan/wpdoctor-redirection-sync-for-astro).

It needs Astro 7 and Node 22.23.4 or later, Astro 7's own minimum; it is tested on Node 22, 24 and 26.

**Status:** in development. Nothing is released yet.

## Setup

The quickest way is `astro add`, with an adapter if the site has none: redirects are answered on
demand.

```sh
npx astro add node @wpdoctor/astro-redirect-sync
```

It installs the package and adds the integration to `astro.config.mjs` with no options:
`wpdoctorredirectSync()`, the name Astro makes from the package's. The site then reads the WordPress
site's address from the server environment variable `WPDOCTOR_WORDPRESS_URL`, and keeps the rules in
memory. That suits one Node server. On Cloudflare, Netlify or Vercel, which run a site in many
instances, give the integration a shared store first (see [Storage](#storage)): a notify reaches
only one instance, so with `memory()` the others keep the rules they have. The build warns when
such a site is left on `memory()`. For Cloudflare:

```sh
npx astro add cloudflare @wpdoctor/astro-redirect-sync
```

Then, in `astro.config.mjs`, give the integration the store:

```js
import wpdoctorredirectSync, { cloudflareKV } from '@wpdoctor/astro-redirect-sync';
// ...
integrations: [wpdoctorredirectSync({ storage: cloudflareKV({ binding: 'REDIRECTS' }) })],
```

and declare its namespace in `cloudflare.config.ts`, with `REDIRECTS: bindings.kv()` in `env`.
Go on from step 3. Or, by hand:

1. Install the package, and an adapter if the site has none.

   ```sh
   npm install @wpdoctor/astro-redirect-sync @astrojs/node
   ```

2. Add the integration to `astro.config.mjs`, with the WordPress site's address and a store
   (see [Storage](#storage)):

   ```js
   import node from '@astrojs/node';
   import { defineConfig } from 'astro/config';
   import redirectSync, { memory } from '@wpdoctor/astro-redirect-sync';

   export default defineConfig({
     adapter: node({ mode: 'standalone' }),
     integrations: [redirectSync({ wordpressUrl: 'https://cms.example.com', storage: memory() })],
   });
   ```

3. Give the server the secret it shares with WordPress, in the environment variable
   `WPDOCTOR_SECRET`: the same value as the plugin's, 32 bytes or more. The integration declares it
   as an optional server secret with `astro:env`, so it is read at runtime and never written into
   the build. On Cloudflare, declare it with `bindings.secret()` in `cloudflare.config.ts`.
   Without the `wordpressUrl` option, give the server `WPDOCTOR_WORDPRESS_URL` the same way. On
   Cloudflare the address isn't secret, so it can also be a text binding with its value in
   `cloudflare.config.ts`: `WPDOCTOR_WORDPRESS_URL: bindings.text('https://cms.example.com')`. Until
   the server has an address, the site serves its pages, redirects nothing, and the sync route
   answers 502 and names the variable.
4. In WordPress, under **Settings → Redirection Sync for Astro**, add the site's address to the
   frontend URLs, with its `base` if it has one, and switch on the redirect module.

From then on, every change to the rules in Redirection reaches the site within about a minute.

## Options

| Option               | Default                    | What it does                                                                                                                                                                                    |
| -------------------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `wordpressUrl`       | `WPDOCTOR_WORDPRESS_URL`   | The WordPress site's address, such as `https://cms.example.com`. Without it, the server environment variable `WPDOCTOR_WORDPRESS_URL` is read at runtime, so each environment can have its own. |
| `restUrl`            | `{wordpressUrl}/wp-json/`  | The REST API's root, for a site without pretty permalinks: `https://cms.example.com/?rest_route=/`.                                                                                             |
| `storage`            | `memory()`                 | Where the rules are kept. See [Storage](#storage).                                                                                                                                              |
| `syncPath`           | `/_wpdoctor/redirect-sync` | Where the sync route answers, under the site's `base`. It must be the same as the plugin's **Sync path** setting.                                                                               |
| `exclude`            | none                       | Paths the middleware leaves alone, besides Astro's own and the sync route: a path such as `/api` (it and every path below it), or a regular expression tested against the path.                 |
| `forwardQueryOnMiss` | `false`                    | When no rule matches a request with a query string, try again without its extra parameters and carry them to the target. Off, requests match as they do in WordPress.                           |
| `redirectBy`         | `'redirection'`            | The `X-Redirect-By` header's value, or `false` for none.                                                                                                                                        |
| `checkInterval`      | `30`                       | Seconds between each server instance's checks of the store for new rules.                                                                                                                       |
| `pollInterval`       | none                       | Seconds between checks with WordPress itself, for a store that no notify reaches, such as `memory()` on several instances.                                                                      |
| `middleware`         | `'pre'`                    | `'pre'` adds the middleware before the site's. `false` adds none: place `redirectMiddleware()` yourself (see [the runtime module](#the-runtime-module)).                                        |

A wrong option stops the build with a message that names it. Credentials never go in the options:
they are written into the server bundle.

## How it stays current

- When the rules change, the WordPress plugin sends a signed notify to the sync route. The route
  pulls the rules from WordPress, writes them to the store, and uses them at once.
- Every server instance keeps the rules in memory, and checks the store's version at most every
  `checkInterval` seconds, after answering, so a request never waits for it.
- An instance with no rules yet reads them from the store, or else from WordPress, and fills an
  empty store.
- When WordPress or the store fails, the rules in memory stay in use. With none at all, nothing
  redirects, and the instance tries again 10 seconds later.

## The sync route

`POST {base}{syncPath}`, injected by the integration. It answers as the plugin expects
(`contract/notify.json` in the repository):

| Status | When                                                                                                   |
| ------ | ------------------------------------------------------------------------------------------------------ |
| 200    | The rules are pulled and stored: `{ version, count, changed, uncompilable, trailingSlash }`            |
| 401    | The signature failed. `expired` or `future` means the clocks disagree, not the secret                  |
| 503    | `WPDOCTOR_SECRET` isn't set, or is shorter than 32 bytes                                               |
| 502    | WordPress couldn't give the rules (or the site has no address for it), or the store couldn't take them |
| 405    | Anything but `POST`                                                                                    |

The signature covers the method, the path and the body, and is good for 5 minutes. A notify sent
again within them is answered again, which is harmless: a sync only pulls.

## Things to know

- **Server output.** Without an adapter the integration adds no route and no middleware, and the
  build warns. The runtime module still works in prerendered pages, with the rules read from
  WordPress at build time.
- **Prerendered pages** are served before any middleware runs, so a rule for the URL of one has no
  effect. Most redirects are for URLs that no longer exist, which reach the middleware.
- **The 404 page** is rendered on demand: the integration makes it so, and says so in the build.
  A request that no page answers gets the 404 page, and a prerendered one is served as a file
  without middleware, so no URL that no longer exists would be redirected. This holds with
  `middleware: false` too, for the site's own `redirectMiddleware()`.
- **`base`.** Rules are matched against the path as requested, the base included.
- **`trailingSlash`** decides which paths reach the redirects: see
  [Trailing slashes](#trailing-slashes).
- **Edge middleware** on Netlify or Vercel runs apart from the functions, so it can't share a
  `memory()` store with the sync route. Use a shared store there.

## Trailing slashes

Keep `trailingSlash` at Astro's default, `'ignore'`, and Redirection's "Ignore trailing slashes"
switched on, its default. Then every rule redirects as it does in WordPress, however its source
is written: `/old-page` and `/old-page/` alike.

With `'always'` or `'never'`, Astro redirects a path it spells otherwise itself, before any
middleware runs: `'always'` adds the trailing slash, unless the last segment has a file extension,
and `'never'` takes it away. A rule sees only the path Astro redirected to. With "Ignore trailing
slashes" on, it still matches that, one redirect later. With it off, a rule whose source has the
other spelling never fires, though it works in WordPress:

| `trailingSlash` | A rule with "Ignore trailing slashes" off never fires when      | Such as                 |
| --------------- | --------------------------------------------------------------- | ----------------------- |
| `'always'`      | Its source doesn't end with `/` and has no file extension       | `/old-page`, `^/old$`   |
| `'never'`       | Its source ends with `/`                                        | `/old-page/`, `^/old/$` |
| any             | Its source ends with two slashes or more, which Astro collapses | `/old-page//`           |

Astro leaves `/` alone, and paths that start with `/_`, `/@`, `/.` or `//`, so rules for those
always fire.

**The integration finds these rules for you.** On every sync it checks the rules against the
site's `trailingSlash`, and:

- answers with their IDs, in `trailingSlash.unreachable`: the WordPress plugin lists them on its
  status panel, each linked to the rule in Redirection, with how to fix it;
- logs a warning that names them, such as
  `1 Redirection rule never fires on this site: with trailingSlash: 'always', Astro redirects every path it matches to the same path with a trailing slash before the middleware runs, and it doesn't match that one. Rule: 12 (/old-page). …`

To fix one, switch on "Ignore trailing slashes" in the rule, or write its source the way the site
spells paths. For a regex rule, make the slash optional: end the pattern with `/?$`. For a regex
rule, the integration reports only what it can be sure of from the pattern. One anchored with
`^/` and `$` that can't match a `?`, such as `^/archive/(\d+)$`, is checked; one such as
`^/shop/(.*)$`, which can, isn't.

With `'always'`, Astro also answers the sync route only with a trailing slash, and the plugin
doesn't follow redirects. Give `syncPath` a file extension, such as `/_wpdoctor/redirect-sync.json`,
here and in the plugin's Sync path setting. The build stops and says so otherwise.

## Storage

The integration keeps the rules it pulls from WordPress in a store that every instance of the site
can read. Choose one with the `storage` option, in `astro.config.mjs`:

```js
import redirectSync, { cloudflareKV } from '@wpdoctor/astro-redirect-sync';

export default defineConfig({
  integrations: [
    redirectSync({ wordpressUrl: 'https://cms.example.com', storage: cloudflareKV({ binding: 'REDIRECTS' }) }),
  ],
});
```

| Value                                         | Host                    | What it needs                                                                                                                                                                 |
| --------------------------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `memory()`                                    | One Node server         | Nothing. With several instances, only the one that gets the notify learns of it: set `pollInterval`, or use a shared store. The build warns on Cloudflare, Netlify or Vercel. |
| `cloudflareKV({ binding })`                   | Cloudflare Workers      | A KV namespace declared with `bindings.kv()` in `cloudflare.config.ts`.                                                                                                       |
| `netlifyBlobs({ name? })`                     | Netlify                 | `@netlify/blobs` installed. The store is `wpdoctor-redirect-sync` unless named; reads are strongly consistent.                                                                |
| `redis({ urlEnv?, keyPrefix? })`              | Node, several instances | `redis` (node-redis) installed, and the database's URL in `REDIS_URL`, or in the variable `urlEnv` names.                                                                     |
| `upstash({ urlEnv?, tokenEnv?, keyPrefix? })` | Vercel, any host        | `@upstash/redis` installed, and the REST URL and token in `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` (or Vercel's `KV_REST_API_URL` and `KV_REST_API_TOKEN`).    |
| `unstorage(sessionDrivers.x(options))`        | Any                     | An unstorage driver, given as Astro's `sessionDrivers` from `astro/config` give one.                                                                                          |

- **No credentials in the config.** `astro.config.mjs` runs at build time and the store is used in
  the server, so each value only names a module and its settings, which are written into the
  server bundle. The modules read URLs and tokens from the environment at runtime. `redis()` and
  `upstash()` refuse a URL or token where the name of its variable goes. An unstorage driver's
  options are written into the bundle too, as they are for Astro's sessions.
- **`keyPrefix`** lets several sites share one Redis database, such as `keyPrefix: 'site-a:'`.
- **Workers KV through unstorage** (`sessionDrivers.cloudflareKVBinding()`) is refused: that driver
  looks the binding up where Astro 7 doesn't put it. Use `cloudflareKV({ binding })`.

### A store of your own

Point `storage` at a module of your site whose default export makes a store from
[`@wpdoctor/astro-wp-core`](../astro-wp-core#storage), or any object with the same `name`, `get`,
`set`, `delete` and `list`:

```js
// astro.config.mjs
storage: { entrypoint: './src/redirect-storage.ts', config: { prefix: 'site-a:' } },
```

```ts
// src/redirect-storage.ts
import { Redis } from 'ioredis';
import { redis } from '@wpdoctor/astro-wp-core';
import type { StorageFactory } from '@wpdoctor/astro-redirect-sync';

const create: StorageFactory<{ prefix: string }> = ({ prefix }, { env }) =>
  redis(new Redis(env('CACHE_URL') ?? ''), { keyPrefix: prefix });

export default create;
```

It is called once per server instance, with the descriptor's `config` and `env()`, which reads a
server environment variable at runtime.

## The runtime module

`@wpdoctor/astro-redirect-sync/runtime` gives a site's own code the redirects. It works in a site
with the integration, which gives it its settings.

### Placing the middleware yourself

By default the integration adds its middleware before the site's (`order: 'pre'`). To place it
yourself, for example after a gate of your own, or to change where redirects point, set
`middleware: false` and add `redirectMiddleware()` to your `sequence()`:

```ts
// src/middleware.ts
import { sequence } from 'astro:middleware';
import { redirectMiddleware } from '@wpdoctor/astro-redirect-sync/runtime';

export const onRequest = sequence(
  siteGate,
  redirectMiddleware({
    transformLocation: (location) => location.replace('https://cms.example.com/', 'https://www.example.com/'),
  }),
);
```

| Option               | Default           | What it does                                                                                                                                                                       |
| -------------------- | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `transformLocation`  | none              | `(location, url, match) => string \| URL`, sync or async: changes where a redirect points before it is sent. It is given the location as WordPress would send it, even when empty. |
| `exclude`            | none              | More paths to leave alone, added to the integration's: a path such as `/api` (it and every path below it) or a regular expression tested against the path.                         |
| `redirectBy`         | the integration's | The `X-Redirect-By` header's value, or `false` for none.                                                                                                                           |
| `forwardQueryOnMiss` | the integration's | Retry a request without its extra query parameters, and carry them to the target.                                                                                                  |

`transformLocation` is only an option here: a function can't cross from `astro.config.mjs` into the
server bundle.

The middleware answers a request with its rule's status and location, as WordPress does. A target
that WordPress cleans to nothing is sent the same way: the rule's status with an empty `Location`
header, unless `transformLocation` replaces it. A request that no rule matches, or that comes while
there are no rules yet, goes on to the site. Every method is redirected, as in WordPress.
Prerendered pages are left alone, since their middleware runs at build time.

### Sitemaps and alternate links

A sitemap or an `hreflang` link shouldn't list a URL that redirects:

```ts
import { getRedirectIndex, hasRule, isRedirected, redirectFor } from '@wpdoctor/astro-redirect-sync/runtime';

await isRedirected('/old-page/'); // true
await redirectFor('/old-page/?a=1'); // { location: '/new-page/', status: 301, ruleId: 12 }

// For many URLs, read the rules once.
const index = await getRedirectIndex();
const listed = urls.filter((url) => index === null || !hasRule(index, url));
```

- `redirectFor(url, options?)` takes a path with its query, or a full URL, and gives the redirect
  the middleware would send (before `transformLocation`), or `null`. Paths the integration
  leaves alone never redirect.
- `isRedirected(url, options?)` is `redirectFor()` as a yes or no.
- `getRedirectIndex(options?)` gives the rules in use, or `null` while there are none.
- Options: `locals`, the request's `Astro.locals`, so a check of the store that falls due can use the
  platform's `waitUntil`; and `forwardQueryOnMiss`, the integration's unless given.

## The matcher

`@wpdoctor/astro-redirect-sync/matcher` is the matching itself, with no Astro: `compileRules()`,
`matchRule()`, `hasRule()` and `sanitizeLocation()`, for other frameworks and for tests.

## Licence

GPL-3.0-or-later. Copyright (C) 2026 Dhanuka Gunarathna. The matcher is derived from the
Redirection plugin by John Godley (GPL-3.0-or-later).
