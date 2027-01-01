# @wpdoctor/astro-redirect-sync-core

The shared code of
[`@wpdoctor/astro-redirect-sync`](https://github.com/dhanukanuwan/astro-redirect-sync/tree/main/packages/astro-redirect-sync#readme),
which applies the WordPress Redirection plugin's redirects on a headless Astro site. Published by
[WPDoctor](https://wpdoctor.se/). It is only for those redirects.

**Documentation:** [wpdoctor.se/en/docs/redirect-sync](https://wpdoctor.se/en/docs/redirect-sync/).

## Do you need it?

Usually not. `@wpdoctor/astro-redirect-sync` installs it for you, and its own `storage` option covers
Node, Cloudflare, Netlify and Vercel.

Install it yourself only to build
[a store of your own](https://github.com/dhanukanuwan/astro-redirect-sync/tree/main/packages/astro-redirect-sync#a-store-of-your-own):
for example, Redis through `ioredis` with your own connection settings.

```sh
npm install @wpdoctor/astro-redirect-sync-core
```

It uses only web APIs, so it runs on Node 22.23.4 or later, Cloudflare Workers and Deno.

## Storage adapters

Each adapter turns a client you already have into the store the integrations use. Give the result to
`@wpdoctor/astro-redirect-sync` from a store module, as its README and the documentation's
[Astro reference](https://wpdoctor.se/en/docs/redirect-sync/astro/) show. A store of your own can also
be any object with these methods:

```ts
interface Storage {
  readonly name: string;
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
  list(prefix: string): Promise<string[]>;
}
```

### `memory()`

```js
import { memory } from '@wpdoctor/astro-redirect-sync-core';

const storage = memory();
```

Keeps everything in this process, so nothing is shared with other processes or survives a
restart. Right for a single Node server, where the notify reaches the one process there is. With
several instances only the one that gets the notify learns of it: poll as well, or use a shared
store.

### `cloudflareKV(namespace)`

```js
import { env } from 'cloudflare:workers';
import { cloudflareKV } from '@wpdoctor/astro-redirect-sync-core';

const storage = cloudflareKV(env.REDIRECTS);
```

Keeps the store in a Workers KV namespace, which every location of the Worker shares. It takes the
binding itself, so this package never imports `cloudflare:workers` and still builds for Node. An
integration's own `cloudflareKV({ binding })` option looks the binding up for you. A missing
binding (`undefined`) is refused with a `TypeError`.

KV's limits apply:

- A write takes up to 60 seconds to reach other locations.
- One write per second to the same key.
- `list()` reads every page, at 1,000 keys a page.

### `redis(client)`

```js
import { createClient } from 'redis';
import { redis } from '@wpdoctor/astro-redirect-sync-core';

const client = createClient({ url: process.env.REDIS_URL });
await client.connect();
const storage = redis(client);
```

Keeps the store in Redis, which every instance of the site shares. It takes a client you've made,
from any of three libraries, and imports none of them:

| Library          | Client                                                       |
| ---------------- | ------------------------------------------------------------ |
| `redis` (4+)     | `createClient({ url })`, connected                           |
| `ioredis`        | `new Redis(url)`                                             |
| `@upstash/redis` | `new Redis({ url, token, automaticDeserialization: false })` |

- **Upstash** works over HTTP, so it runs on Workers and edge functions too. Without
  `automaticDeserialization: false`, Upstash reads a stored `'42'` back as the number 42, so the
  adapter refuses such a client with a `TypeError`.
- **A key prefix** lets several sites share one database: each lists only its own keys. Give it as
  `redis(client, { keyPrefix: 'site-a:' })`, with any of the three clients, or as the `keyPrefix`
  of a node-redis or ioredis client; both are kept, the client's first. Keys are checked before the
  prefix goes on, so they can still be 200 characters long.
- **One Redis server**, not a cluster: `list()` uses `SCAN`, which sees one node's keys.

### `netlifyBlobs(store)`

```js
import { getStore } from '@netlify/blobs';
import { netlifyBlobs } from '@wpdoctor/astro-redirect-sync-core';

const storage = netlifyBlobs(getStore({ name: 'wpdoctor-redirect-sync', consistency: 'strong' }));
```

Keeps the store in Netlify Blobs, which every function and edge function of the site shares. It
takes a store from `getStore()`, and imports nothing from `@netlify/blobs`.

- **Every read is strongly consistent**, whatever the store was made with, so an instance never
  acts on a version older than the last write. Netlify's functions and edge functions have what a
  strong read needs.
- `list()` reads every page.

### `unstorage(driver)`

```js
import fsLiteDriver from 'unstorage/drivers/fs-lite';
import { unstorage } from '@wpdoctor/astro-redirect-sync-core';

const storage = unstorage(fsLiteDriver({ base: '.redirects' }));
```

Keeps the store in any [unstorage](https://unstorage.unjs.io/) driver, such as those behind Astro's
session drivers. Pass the driver itself, not a storage from `createStorage()`, which would read JSON
in values back as objects and numbers; such a storage is refused with a `TypeError`, and so is a
driver that can't write.

- **Keys are encoded** into one segment of `a–z 0–9 - _` before the driver sees them, and decoded
  when listed: drivers read `:` as a path separator and `.` and `..` as path segments, and a disk
  may not tell `a` from `A`. Uppercase letters, `_`, `:` and `.` take two characters each, so a
  file system driver needs the encoded key to fit a file name (255 bytes on most).
- **Values** must come back as text. A driver that parses them, as unstorage's `upstash` driver
  does without `automaticDeserialization: false`, fails the read with a `TypeError`.
- `list()` asks the driver for every key and keeps those that start with the prefix, and leaves out
  keys that aren't encoded ones, as when the store is shared. It suits a store of a few keys, which
  is what the integrations keep.

## Report a bug, a security issue or a feature request

Report a security issue privately with
[Report a vulnerability](https://github.com/dhanukanuwan/astro-redirect-sync/security/advisories/new)
on GitHub, not in a public issue:
[SECURITY.md](https://github.com/dhanukanuwan/astro-redirect-sync/blob/main/SECURITY.md) says what to
include. For a bug or a feature request,
[open an issue](https://github.com/dhanukanuwan/astro-redirect-sync/issues/new/choose) and choose the
form.

## For developers

Request signing (`sign()`, `verify()`), the WordPress client (`wordpressClient()`) and the rules every
store follows are described in
[How the packages work](https://github.com/dhanukanuwan/astro-redirect-sync/blob/main/docs/how-it-works.md#astro-redirect-sync-core).

## Licence

GPL-3.0-or-later. Copyright (C) 2026 Dhanuka Gunarathna.
