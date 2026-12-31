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

## Licence

GPL-3.0-or-later. Copyright (C) 2026 Dhanuka Gunarathna.
