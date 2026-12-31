# @wpdoctor/astro-wp-core

The shared core of [WPDoctor](https://wpdoctor.se/)'s Astro integrations for headless WordPress,
such as [`@wpdoctor/astro-redirect-sync`](../astro-redirect-sync). They depend on it, so you
rarely install it yourself.

It uses only web APIs (Web Crypto, `fetch`), so it runs on Node 22.23.4 or later (tested on 22, 24
and 26), Cloudflare Workers and Deno.

**Status:** in development. Nothing is released yet.

## Request signing

WordPress and the frontend sign the requests they send each other with a shared secret: the
WordPress plugin signs its notify to the frontend, and the frontend signs its read of the rules
endpoint. A signed request carries two headers:

- `X-WPDoctor-Timestamp`: the time of signing, in Unix seconds.
- `X-WPDoctor-Signature`: `sha256=` and the lowercase hex HMAC-SHA256, keyed with the secret, over
  `timestamp + "." + METHOD + "." + path + "." + body`. The path is the request target as sent,
  with its query string; the body is the raw body, empty for a `GET`.

```js
import { sign, verify } from '@wpdoctor/astro-wp-core';

const headers = await sign(secret, { method: 'GET', path: '/wp-json/wpdoctor/v1/redirects' });
// { 'X-WPDoctor-Timestamp': '1798761600', 'X-WPDoctor-Signature': 'sha256=…' }

const result = await verify(secret, {
  method: request.method,
  path: url.pathname + url.search,
  body: new Uint8Array(await request.arrayBuffer()),
  timestamp: request.headers.get('X-WPDoctor-Timestamp'),
  signature: request.headers.get('X-WPDoctor-Signature'),
});
```

`verify()` checks the format, then the signature (in constant time), then the time, and gives the
first result that applies:

| Result          | When                                                                      |
| --------------- | ------------------------------------------------------------------------- |
| `malformed`     | A header is missing, or isn't in the form above                           |
| `bad-signature` | Not signed with this secret, or the request changed after signing         |
| `expired`       | Signed with this secret, more than 300 seconds before this server's clock |
| `future`        | Signed with this secret, more than 300 seconds after this server's clock  |
| `valid`         | None of the above                                                         |

Because the time is checked last, `expired` and `future` mean the secret is right and only the two
servers' clocks disagree.

Both functions take the time in Unix seconds as an optional last argument, for tests. Both throw a
`TypeError` for an empty secret. `isUsableSecret(secret)` tells whether a secret is long enough to
use: at least 32 bytes in UTF-8 (`MIN_SECRET_LENGTH`), as the WordPress plugin requires.

## WordPress client

`wordpressClient()` reads the WPDoctor plugin's REST routes:

```js
import { wordpressClient, WordPressError } from '@wpdoctor/astro-wp-core';

const wordpress = wordpressClient({
  url: 'https://cms.example.com', // where WordPress is, with its subfolder if it has one
  auth: { secret: process.env.WPDOCTOR_SECRET },
  // or: auth: { username: 'astro', applicationPassword: 'abcd efgh ijkl mnop qrst uvwx' },
});

const result = await wordpress.get('wpdoctor/v1/redirects', { schema: 1, ifNoneMatch: etag });
if (result.status === 304) {
  // what you hold is still current
} else {
  result.data; // the payload, with schema 1
  result.etag; // its ETag, for the next ifNoneMatch
}
```

| Option       | Default            | What it does                                                                                                 |
| ------------ | ------------------ | ------------------------------------------------------------------------------------------------------------ |
| `url`        |                    | The WordPress site's address. Required.                                                                      |
| `auth`       |                    | `{ secret }` signs each request; `{ username, applicationPassword }` uses an Application Password. Required. |
| `restUrl`    | `{url}/wp-json/`   | The REST API's root, when it is elsewhere, such as `https://cms.example.com/?rest_route=/`                   |
| `timeout`    | `6000`             | Milliseconds one attempt may take, the body included                                                         |
| `retryDelay` | `500`              | Milliseconds before the retry                                                                                |
| `fetch`      | the global `fetch` | The `fetch` to use                                                                                           |

Each request is tried once more after a timeout, a failed connection or a 5xx answer, and signed
again for the retry. Two attempts and the pause fit inside the 15 seconds the plugin waits for a
frontend to answer its notify. Redirects aren't followed: the signature covers the path, so set
`url` to the address WordPress answers at.

A request that fails throws a `WordPressError`, whose `message` says what happened in words and
whose `kind` says what kind of failure it was:

| `kind`             | When                                                                                           |
| ------------------ | ---------------------------------------------------------------------------------------------- |
| `timeout`          | No complete answer in time, twice                                                              |
| `network`          | WordPress couldn't be reached, twice                                                           |
| `redirect`         | WordPress answered with a redirect; `location` says where to                                   |
| `unauthorized`     | 401; `code` is WordPress's error code, and `signature` why it refused the signature, if it did |
| `forbidden`        | 403: the user isn't allowed to do this                                                         |
| `http`             | Any other status, such as a 503 twice; `status` and `code` say which                           |
| `invalid-response` | A 200 that isn't JSON, or isn't the payload it should be                                       |
| `schema`           | A payload of another schema than the one asked for, or none                                    |

A `signature` of `expired` or `future` means the secret is right and the two servers' clocks
differ by more than 5 minutes.

## Storage

An integration keeps what it pulls from WordPress in a store that every instance of the site can
read. Each adapter gives the same small interface, `Storage`:

```ts
interface Storage {
  readonly name: string;
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
  list(prefix: string): Promise<string[]>;
}
```

- **Keys** are 1–200 characters of `A–Z a–z 0–9 : . _ -`, other than `.` and `..`, and case counts.
  An adapter refuses any other key with a `TypeError` (`isStorageKey()` and `assertStorageKey()`
  check one).
- **Values** are strings, kept exactly.
- `get()` gives `null` for a key that isn't there. `set()` replaces; deleting a missing key is no
  error.
- `list(prefix)` gives every key that starts with the prefix, in no particular order; an empty
  prefix gives them all.
- A store may be eventually consistent between locations, as Workers KV is: write a value before
  the key that points at it, and cope with a key that isn't there yet.

### `memory()`

```js
import { memory } from '@wpdoctor/astro-wp-core';

const storage = memory();
```

Keeps everything in this process, so nothing is shared with other processes or survives a
restart. Right for a single Node server, where the notify reaches the one process there is. With
several instances only the one that gets the notify learns of it: poll as well, or use a shared
store.

### `cloudflareKV(namespace)`

```js
import { env } from 'cloudflare:workers';
import { cloudflareKV } from '@wpdoctor/astro-wp-core';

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
import { redis } from '@wpdoctor/astro-wp-core';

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
import { netlifyBlobs } from '@wpdoctor/astro-wp-core';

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
import { unstorage } from '@wpdoctor/astro-wp-core';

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

Each adapter passes the same contract tests (`packages/astro-wp-core/test/storage-contract.ts`).
`redis()` also runs them against a real Redis, and against Upstash's REST API through
serverless-redis-http; `netlifyBlobs()` against Netlify Blobs' local sandbox; `unstorage()` with
unstorage's memory and fs-lite drivers.

## Licence

GPL-3.0-or-later. Copyright (C) 2026 Dhanuka Gunarathna.
