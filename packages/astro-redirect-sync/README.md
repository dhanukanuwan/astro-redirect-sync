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

## Licence

GPL-3.0-or-later. Copyright (C) 2026 Dhanuka Gunarathna. The matcher is derived from the
Redirection plugin by John Godley (GPL-3.0-or-later).
