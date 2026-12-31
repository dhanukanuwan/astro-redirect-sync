# @wpdoctor/astro-wp-core

The shared core of [WPDoctor](https://wpdoctor.se/)'s Astro integrations for headless WordPress,
such as [`@wpdoctor/astro-redirect-sync`](../astro-redirect-sync). They depend on it, so you
rarely install it yourself.

It uses only web APIs (Web Crypto, `fetch`), so it runs on Node, Cloudflare Workers and Deno.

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

## Licence

GPL-3.0-or-later. Copyright (C) 2026 Dhanuka Gunarathna.
