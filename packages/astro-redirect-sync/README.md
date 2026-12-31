# @wpdoctor/astro-redirect-sync

Applies the WordPress [Redirection](https://redirection.me/) plugin's rules in a headless Astro
site, kept in sync within about a minute of every change. Published by
[WPDoctor](https://wpdoctor.se/). It works with the WordPress plugin
[WPDoctor Astro Headless Bridge](https://github.com/dhanukanuwan/wpdoctor-astro-headless-bridge).

It needs Astro 7 and Node 22.23.4 or later, Astro 7's own minimum; it is tested on Node 22, 24 and 26.

**Status:** in development. Nothing is released yet. The integration itself is still being built;
this README grows with it. The matcher and the `storage` option's values are here now.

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

| Value                                         | Host                    | What it needs                                                                                                                                                              |
| --------------------------------------------- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `memory()`                                    | One Node server         | Nothing. With several instances, only the one that gets the notify learns of it: set `pollInterval`, or use a shared store.                                                |
| `cloudflareKV({ binding })`                   | Cloudflare Workers      | A KV namespace declared with `bindings.kv()` in `cloudflare.config.ts`.                                                                                                    |
| `netlifyBlobs({ name? })`                     | Netlify                 | `@netlify/blobs` installed. The store is `wpdoctor-redirect-sync` unless named; reads are strongly consistent.                                                             |
| `redis({ urlEnv?, keyPrefix? })`              | Node, several instances | `redis` (node-redis) installed, and the database's URL in `REDIS_URL`, or in the variable `urlEnv` names.                                                                  |
| `upstash({ urlEnv?, tokenEnv?, keyPrefix? })` | Vercel, any host        | `@upstash/redis` installed, and the REST URL and token in `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` (or Vercel's `KV_REST_API_URL` and `KV_REST_API_TOKEN`). |
| `unstorage(sessionDrivers.x(options))`        | Any                     | An unstorage driver, given as Astro's `sessionDrivers` from `astro/config` give one.                                                                                       |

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

## Licence

GPL-3.0-or-later. Copyright (C) 2026 Dhanuka Gunarathna. The matcher is derived from the
Redirection plugin by John Godley (GPL-3.0-or-later).
