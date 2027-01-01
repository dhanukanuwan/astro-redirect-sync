# How the packages work

For maintainers, and for developers who build on the packages. Users: see the
[`@wpdoctor/astro-redirect-sync` README](../packages/astro-redirect-sync/README.md). Setting up the
repository, tests and releases: [development.md](development.md). What the WordPress plugin and the
packages exchange, with test data both sides are held to: [contract/README.md](../contract/README.md).

## astro-redirect-sync

### How it stays current

- When the rules change, the WordPress plugin sends a signed notify to the sync route. The route
  pulls the rules from WordPress, writes them to the store, and uses them at once.
- Every server instance keeps the rules in memory, and checks the store's version at most every
  `checkInterval` seconds, after answering, so a request never waits for it.
- An instance with no rules yet reads them from the store, or else from WordPress, and fills an
  empty store.
- When WordPress or the store fails, the rules in memory stay in use. With none at all, nothing
  redirects, and the instance tries again 10 seconds later.

### The sync route

`POST {base}{syncPath}`, injected by the integration. It answers as the plugin expects
([`contract/notify.json`](../contract/notify.json)):

| Status | When                                                                                                   |
| ------ | ------------------------------------------------------------------------------------------------------ |
| 200    | The rules are pulled and stored: `{ version, count, changed, uncompilable, trailingSlash }`            |
| 401    | The signature failed. `expired` or `future` means the clocks disagree, not the secret                  |
| 503    | `WPDOCTOR_SECRET` isn't set, or is shorter than 32 bytes                                               |
| 502    | WordPress couldn't give the rules (or the site has no address for it), or the store couldn't take them |
| 405    | Anything but `POST`                                                                                    |

The signature covers the method, the path and the body, and is good for 5 minutes. A notify sent
again within them is answered again, which is harmless: a sync only pulls.

### The matcher

`@wpdoctor/astro-redirect-sync/matcher` is the matching itself, with no Astro: `compileRules()`,
`matchRule()`, `hasRule()` and `sanitizeLocation()`, for other frameworks and for tests.

## astro-redirect-sync-core

### Request signing

WordPress and the frontend sign the requests they send each other with a shared secret: the
WordPress plugin signs its notify to the frontend, and the frontend signs its read of the rules
endpoint. A signed request carries two headers:

- `X-WPDoctor-Timestamp`: the time of signing, in Unix seconds.
- `X-WPDoctor-Signature`: `sha256=` and the lowercase hex HMAC-SHA256, keyed with the secret, over
  `timestamp + "." + METHOD + "." + path + "." + body`. The path is the request target as sent,
  with its query string; the body is the raw body, empty for a `GET`.

```js
import { sign, verify } from '@wpdoctor/astro-redirect-sync-core';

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

### WordPress client

`wordpressClient()` reads the WPDoctor plugin's REST routes:

```js
import { wordpressClient, WordPressError } from '@wpdoctor/astro-redirect-sync-core';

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

### The storage interface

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

Each adapter passes the same contract tests (`packages/astro-redirect-sync-core/test/storage-contract.ts`).
`redis()` also runs them against a real Redis, and against Upstash's REST API through
serverless-redis-http; `netlifyBlobs()` against Netlify Blobs' local sandbox; `unstorage()` with
unstorage's memory and fs-lite drivers.
