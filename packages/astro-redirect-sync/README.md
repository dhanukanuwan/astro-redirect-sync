# @wpdoctor/astro-redirect-sync

Applies the redirects you manage in the WordPress [Redirection](https://redirection.me/) plugin on a
headless Astro site, and keeps them in sync within about a minute of every change. Published by
[WPDoctor](https://wpdoctor.se/).

**Documentation:** [wpdoctor.se/en/docs/redirect-sync](https://wpdoctor.se/en/docs/redirect-sync/), with a guide for each host (Node,
Cloudflare, Netlify and Vercel) and troubleshooting.

## Why this exists

Many sites use WordPress as a headless CMS: editors write in WordPress, and an Astro site shows the
pages to visitors. Visitors never reach WordPress, so the redirects editors make in the Redirection
plugin stop working. A visitor who opens an old link gets a 404 from the Astro site.

The usual workarounds all take redirects out of editors' hands. Developers copy the rules into
`astro.config.mjs` or the host's redirect file, and every change then waits for a developer and a
deploy.

This package, with the WordPress plugin
[WPDoctor Redirection Sync for Astro](https://github.com/dhanukanuwan/wpdoctor-redirection-sync-for-astro),
fixes that:

- Editors keep managing redirects in Redirection, as they always have.
- The Astro site applies every change within about a minute, with no rebuild and no deploy.
- Each redirect behaves as it does in WordPress: same match, same target, same status. The matching
  is tested against Redirection itself, on thousands of rules and URLs.

The package does only this. It works only with the Redirection plugin and the WPDoctor plugin, and it
doesn't fetch posts, pages or anything else from WordPress for your site.

## How it works, in short

1. An editor changes a redirect in Redirection.
2. The WordPress plugin sends your Astro site a signed notice to the **sync route**, a small endpoint
   this package adds (`/_wpdoctor/redirect-sync`).
3. The Astro site fetches the new rules from WordPress and keeps them in a **store**: memory, or a
   shared store such as Cloudflare KV, Redis or Netlify Blobs when the site runs on many servers.
4. The package's middleware answers every request that matches a rule with the redirect, before your
   pages run. Other requests go on to your site as before.

## What you need

- **Astro 7**, on **Node 22.23.4** or later (Astro 7's own minimum).
- **An adapter**, such as `@astrojs/node`, `@astrojs/cloudflare`, `@astrojs/netlify` or
  `@astrojs/vercel`: redirects are answered on demand, so the site needs a server. Your pages can
  still be prerendered.
- **WordPress with the Redirection plugin and the WPDoctor Redirection Sync for Astro plugin.**
  Follow steps 1 to 3 of the
  [plugin's setup](https://github.com/dhanukanuwan/wpdoctor-redirection-sync-for-astro#install-and-set-up)
  first, so that you have the **shared secret**.
- The two sites must reach each other. WordPress sends requests to the Astro site's public address
  over `https`. The Astro site's server fetches the rules from WordPress's address.

## Install and set up

### Step 1: Get the secret from WordPress

In WordPress, go to **Settings → Redirection Sync for Astro**, press **Generate a secret** under
**Shared secret**, and copy it. It is shown only once. If you missed it, press **Replace the secret**.

### Step 2: Install the package for your host

Pick your host. Each section installs the package and chooses where the rules are kept. The
documentation has a step-by-step guide for each: [Node](https://wpdoctor.se/en/docs/redirect-sync/hosts/node/),
[Cloudflare](https://wpdoctor.se/en/docs/redirect-sync/hosts/cloudflare/), [Netlify](https://wpdoctor.se/en/docs/redirect-sync/hosts/netlify/) and [Vercel](https://wpdoctor.se/en/docs/redirect-sync/hosts/vercel/).

#### Node, on one server

```sh
npx astro add node @wpdoctor/astro-redirect-sync
```

That's all for the config. `astro add` installs the package and adds `wpdoctorredirectSync()` to
`astro.config.mjs`. With no options, the rules are kept in the server's memory, which is right for one
Node process.

#### Node, on several servers or processes

A notice from WordPress reaches only one server, so they need a shared store. With Redis:

```sh
npx astro add node @wpdoctor/astro-redirect-sync
npm install redis
```

Then give the integration the store, in `astro.config.mjs`:

```js
import node from '@astrojs/node';
import { defineConfig } from 'astro/config';
import redirectSync, { redis } from '@wpdoctor/astro-redirect-sync';

export default defineConfig({
  adapter: node({ mode: 'standalone' }),
  integrations: [redirectSync({ storage: redis() })],
});
```

`redis()` reads the database's address from the environment variable `REDIS_URL` when the server
starts (step 3).

#### Cloudflare Workers

```sh
npx astro add cloudflare @wpdoctor/astro-redirect-sync
```

A Worker runs in many places at once, so keep the rules in Workers KV. In `astro.config.mjs`:

```js
import cloudflare from '@astrojs/cloudflare';
import { defineConfig } from 'astro/config';
import redirectSync, { cloudflareKV } from '@wpdoctor/astro-redirect-sync';

export default defineConfig({
  adapter: cloudflare(),
  integrations: [redirectSync({ storage: cloudflareKV({ binding: 'REDIRECTS' }) })],
});
```

Then declare the KV namespace and the secret in `cloudflare.config.ts`:

```ts
import { bindings, defineConfig } from 'cf/config';

export default defineConfig({
  worker: {
    name: 'my-site',
    compatibilityDate: '2026-12-01',
    env: {
      REDIRECTS: bindings.kv(),
      WPDOCTOR_SECRET: bindings.secret(),
    },
  },
});
```

If your project uses `wrangler.jsonc` instead, create a KV namespace in the Cloudflare dashboard
(**Storage & Databases → KV → Create**) and add it under `kv_namespaces` with the binding
`REDIRECTS` and the namespace's `id`.

#### Netlify

```sh
npx astro add netlify @wpdoctor/astro-redirect-sync
npm install @netlify/blobs
```

In `astro.config.mjs`:

```js
import netlify from '@astrojs/netlify';
import { defineConfig } from 'astro/config';
import redirectSync, { netlifyBlobs } from '@wpdoctor/astro-redirect-sync';

export default defineConfig({
  adapter: netlify(),
  integrations: [redirectSync({ storage: netlifyBlobs() })],
});
```

Netlify Blobs needs no setup: the store, `wpdoctor-redirect-sync`, is created on first use.

#### Vercel

```sh
npx astro add vercel @wpdoctor/astro-redirect-sync
npm install @upstash/redis
```

In `astro.config.mjs`:

```js
import vercel from '@astrojs/vercel';
import { defineConfig } from 'astro/config';
import redirectSync, { upstash } from '@wpdoctor/astro-redirect-sync';

export default defineConfig({
  adapter: vercel(),
  integrations: [redirectSync({ storage: upstash() })],
});
```

Add an Upstash Redis database to the project (Vercel dashboard: **Storage → Create Database →
Upstash for Redis**). It sets `KV_REST_API_URL` and `KV_REST_API_TOKEN`, which `upstash()` reads.
Outside Vercel, set `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` instead.

### Step 3: Set the environment variables

The server needs two values at runtime. They never go in `astro.config.mjs`, which would write them
into the build.

| Variable                 | Value                                                                              |
| ------------------------ | ---------------------------------------------------------------------------------- |
| `WPDOCTOR_SECRET`        | The secret from step 1. Exactly the same as WordPress's, 32 characters or more.    |
| `WPDOCTOR_WORDPRESS_URL` | The WordPress site's address, such as `https://cms.example.com`. No trailing path. |

Also set the store's variables from step 2, if it has any (`REDIS_URL`, for example).

How to set them, by host:

- **Node:** put them in the server's environment, with your process manager (systemd, PM2, Docker…),
  or in a `.env` file next to the site that the start command loads:

  ```sh
  node --env-file=.env dist/server/entry.mjs
  ```

  ```sh
  # .env (keep it out of git)
  WPDOCTOR_SECRET=paste-the-secret-here
  WPDOCTOR_WORDPRESS_URL=https://cms.example.com
  ```

- **Cloudflare:** in the dashboard, **Workers & Pages → your Worker → Settings → Variables and
  Secrets**: add `WPDOCTOR_SECRET` as a **Secret** and `WPDOCTOR_WORDPRESS_URL` as **Text**. Or from
  a terminal: `npx wrangler secret put WPDOCTOR_SECRET`. For `astro dev` and `astro preview`, put both
  in a `.dev.vars` file (keep it out of git). The address isn't secret, so you can also write it in
  `cloudflare.config.ts`: `WPDOCTOR_WORDPRESS_URL: bindings.text('https://cms.example.com')`.
- **Netlify:** **Site configuration → Environment variables → Add a variable**, for the Functions
  scope. Mark `WPDOCTOR_SECRET` as secret.
- **Vercel:** **Project → Settings → Environment Variables**, for each environment (Production,
  Preview) that syncs.

Each environment (production, staging) should have its own WordPress and its own secret.

### Step 4: Build and deploy

```sh
npm run build
```

Read the build output. It says when something needs fixing (see
[Build errors and warnings](#build-errors-and-warnings)). This line is expected, and means the 404
page is kept on demand so that gone pages can be redirected:

```text
[@wpdoctor/astro-redirect-sync] src/pages/404.astro is rendered on demand, so that redirects also reach paths no page answers: a prerendered 404 page is served without middleware.
```

Then deploy as you normally do.

### Step 5: Add the site in WordPress and sync

1. In WordPress, go to **Settings → Redirection Sync for Astro**.
2. Under **Frontend URLs**, enter the Astro site's public address, such as `https://www.example.com`.
   If the site has a `base` in `astro.config.mjs`, include it: `https://example.com/shop`.
3. Press **Save Changes**, then **Sync now** at the top.
4. The **Result** column says **Waiting for the report** for a moment: the site has the notice and
   is fetching the redirects. Reload the page. It should then say **Synced: new rules**, and
   **Rules** how many redirects the site holds. If it says something else, see the
   [plugin's troubleshooting table](https://github.com/dhanukanuwan/wpdoctor-redirection-sync-for-astro#the-result-in-the-sync-status),
   and the Astro server's log.

### Step 6: Test a redirect

Pick a redirect from **Tools → Redirection** in WordPress, such as `/old-page/` to `/new-page/`:

```sh
curl -I https://www.example.com/old-page/
```

You should see:

```http
HTTP/2 301
location: /new-page/
x-redirect-by: redirection
```

From now on, every change in Redirection reaches the site within about a minute.

## Options

All options are optional. Set them in `astro.config.mjs`: `redirectSync({ … })`. The
[Astro reference](https://wpdoctor.se/en/docs/redirect-sync/astro/) in the documentation covers them, storage and the runtime API in more
detail.

| Option               | Default                    | What it does                                                                                                                                                                                                         |
| -------------------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `storage`            | `memory()`                 | Where the rules are kept. See [Storage](#storage).                                                                                                                                                                   |
| `wordpressUrl`       | `WPDOCTOR_WORDPRESS_URL`   | The WordPress site's address. Leave it out to read the environment variable at runtime, so each environment can have its own.                                                                                        |
| `restUrl`            | `{wordpressUrl}/wp-json/`  | The REST API's root, for a WordPress without pretty permalinks: `https://cms.example.com/?rest_route=/`.                                                                                                             |
| `syncPath`           | `/_wpdoctor/redirect-sync` | Where the sync route answers, under the site's `base`. If you change it, set the same path in the plugin's **Sync path** setting.                                                                                    |
| `exclude`            | none                       | A list of paths never redirected, besides Astro's own and the sync route. Each is a path such as `'/api'` (it and everything below it), or a regular expression tested against the path: `['/api', /^\/preview\//]`. |
| `forwardQueryOnMiss` | `false`                    | When no rule matches a URL with a query string, try again without its extra parameters, and add them to the target. Off, URLs match exactly as in WordPress.                                                         |
| `redirectBy`         | `'redirection'`            | The `X-Redirect-By` header's value, or `false` for none.                                                                                                                                                             |
| `checkInterval`      | `30`                       | Seconds between each server's checks of the store for new rules.                                                                                                                                                     |
| `pollInterval`       | none                       | Seconds between checks with WordPress itself. Only for a store that WordPress's notice can't reach, such as `memory()` on several servers.                                                                           |
| `middleware`         | `'pre'`                    | `'pre'` runs the redirects before your own middleware. `false` adds none, so you place it yourself (see [Placing the middleware yourself](#placing-the-middleware-yourself)).                                        |

A wrong option stops the build with a message that names it.

## Storage

| `storage`                                     | For                     | What it needs                                                                                                                                                               |
| --------------------------------------------- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `memory()`                                    | One Node server         | Nothing.                                                                                                                                                                    |
| `redis({ urlEnv?, keyPrefix? })`              | Node on several servers | `npm install redis`, and the database's URL in `REDIS_URL` (or in the variable `urlEnv` names).                                                                             |
| `cloudflareKV({ binding })`                   | Cloudflare Workers      | A KV namespace bound under that name.                                                                                                                                       |
| `netlifyBlobs({ name? })`                     | Netlify                 | `npm install @netlify/blobs`.                                                                                                                                               |
| `upstash({ urlEnv?, tokenEnv?, keyPrefix? })` | Vercel, or any host     | `npm install @upstash/redis`, and the REST URL and token in `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`, or Vercel's `KV_REST_API_URL` and `KV_REST_API_TOKEN`. |
| `unstorage(sessionDrivers.x(options))`        | Any                     | An unstorage driver, given the way Astro's `sessionDrivers` (from `astro/config`) give one.                                                                                 |

- **Several sites, one Redis:** give each its own `keyPrefix`, such as `keyPrefix: 'site-a:'`.
- **No credentials in the config:** pass the _name_ of a variable (`urlEnv: 'CACHE_URL'`), never its
  value. The build refuses a URL or token where a variable name goes.

### A store of your own

Point `storage` at a module of your site whose default export makes the store, with an adapter from
[`@wpdoctor/astro-redirect-sync-core`](https://github.com/dhanukanuwan/astro-redirect-sync/tree/main/packages/astro-redirect-sync-core#readme):

```js
// astro.config.mjs
storage: { entrypoint: './src/redirect-storage.ts', config: { prefix: 'site-a:' } },
```

```ts
// src/redirect-storage.ts
import { Redis } from 'ioredis';
import { redis } from '@wpdoctor/astro-redirect-sync-core';
import type { StorageFactory } from '@wpdoctor/astro-redirect-sync';

const create: StorageFactory<{ prefix: string }> = ({ prefix }, { env }) =>
  redis(new Redis(env('CACHE_URL') ?? ''), { keyPrefix: prefix });

export default create;
```

It runs once per server, with the `config` you gave and `env()`, which reads an environment variable
at runtime.

## Trailing slashes

Keep Astro's `trailingSlash` at its default, `'ignore'`, and Redirection's **Ignore trailing
slashes** switched on, its default. Then every redirect works as in WordPress, with or without a
slash at the end of the URL.

With `trailingSlash: 'always'` or `'never'`, Astro adds or removes the slash itself, before the
redirects run. A redirect whose "Ignore trailing slashes" is off, and whose source is spelled the
other way, then never fires:

| `trailingSlash` | A redirect with "Ignore trailing slashes" off never fires when its source |
| --------------- | ------------------------------------------------------------------------- |
| `'always'`      | doesn't end with `/` and has no file extension, such as `/old-page`       |
| `'never'`       | ends with `/`, such as `/old-page/`                                       |
| any             | ends with two slashes or more, such as `/old-page//`                      |

You don't have to find these yourself: on every sync the package reports them to WordPress, which
lists them in the sync status with how to fix each, and it logs a warning that names them. To fix
one, switch on "Ignore trailing slashes" in the redirect, or write its source the way your site
spells URLs. For a regex redirect, end the pattern with `/?$`.

**With `trailingSlash: 'always'`, change the sync path too.** Astro would answer the sync route only
with a trailing slash, and WordPress doesn't follow redirects. Give `syncPath` a file extension, here
and in the plugin's **Sync path** setting:

```js
redirectSync({ syncPath: '/_wpdoctor/redirect-sync.json' });
```

The build stops with an error until you do.

## Placing the middleware yourself

By default the redirects run before your own middleware. To run them after it, for example after a
password gate, or to change where redirects point, set `middleware: false` and add
`redirectMiddleware()` to your `sequence()`:

```ts
// src/middleware.ts
import { sequence } from 'astro:middleware';
import { redirectMiddleware } from '@wpdoctor/astro-redirect-sync/runtime';

export const onRequest = sequence(
  siteGate,
  redirectMiddleware({
    // Optional: rewrite targets that point at the WordPress address.
    transformLocation: (location) => location.replace('https://cms.example.com/', 'https://www.example.com/'),
  }),
);
```

| Option               | Default           | What it does                                                                                                 |
| -------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------ |
| `transformLocation`  | none              | `(location, url, match) => string \| URL`, sync or async: changes where a redirect points before it is sent. |
| `exclude`            | none              | A list of more paths to leave alone, added to the integration's.                                             |
| `redirectBy`         | the integration's | The `X-Redirect-By` header's value, or `false` for none.                                                     |
| `forwardQueryOnMiss` | the integration's | As the integration's option.                                                                                 |

`transformLocation` can only be given here: a function can't go through `astro.config.mjs`.

## Sitemaps and alternate links

A sitemap or an `hreflang` link shouldn't list a URL that redirects. The runtime module tells you
which do:

```ts
import { getRedirectIndex, hasRule, isRedirected, redirectFor } from '@wpdoctor/astro-redirect-sync/runtime';

await isRedirected('/old-page/'); // true
await redirectFor('/old-page/?a=1'); // { location: '/new-page/', status: 301, ruleId: 12 }

// For many URLs, read the rules once.
const index = await getRedirectIndex();
const listed = urls.filter((url) => index === null || !hasRule(index, url));
```

- `redirectFor(url)` gives the redirect a URL would get, or `null`. It takes a path with its query,
  or a full URL.
- `isRedirected(url)` is the same as a yes or no.
- `getRedirectIndex()` gives the rules in use, or `null` before the first sync.
- Each takes an optional `{ locals: Astro.locals }`, so a store check that falls due can finish after
  the response on hosts that support it.

## Things to know

- **Pages that still exist win.** A prerendered page is served before any middleware runs, so a
  redirect for its URL has no effect. Delete the page, or render it on demand. Most redirects are for
  URLs that no longer exist, and those always reach the redirects.
- **The 404 page is rendered on demand**, so that URLs no page answers reach the redirects. The build
  says so.
- **`base`:** rules are matched against the full path, the base included. Write the redirects in
  Redirection with the base.
- **Netlify and Vercel edge middleware** runs apart from the functions, so it can't share `memory()`
  with them. Use a shared store there.
- **Several environments:** give each its own WordPress address and secret. Don't point staging at
  production's WordPress.

More in the documentation's [limits and gotchas](https://wpdoctor.se/en/docs/redirect-sync/limits/).

## Troubleshooting

The documentation's [troubleshooting page](https://wpdoctor.se/en/docs/redirect-sync/troubleshooting/) covers both sides, WordPress
and Astro.

### Build errors and warnings

| The build says                                                                          | What to do                                                                                                       |
| --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `redirectSync() options: …`                                                             | An option is wrong; the message names it and says what it takes. Fix it in `astro.config.mjs`.                   |
| `with trailingSlash: 'always', Astro answers … only at …/`                              | Give `syncPath` a file extension, here and in the plugin's Sync path: see [Trailing slashes](#trailing-slashes). |
| `the storage module … can't be found`                                                   | Install the store's package: `redis`, `@upstash/redis` or `@netlify/blobs`.                                      |
| `unstorage() can't use the cloudflareKVBinding driver`                                  | Use `cloudflareKV({ binding: 'REDIRECTS' })` instead.                                                            |
| Warning: `Redirects need on-demand rendering: add an adapter`                           | The site has no adapter, so there's no sync route and nothing redirects. Add one (step 2).                       |
| Warning: `storage is memory(), which keeps the rules in each server instance's memory…` | Your host runs many instances, and the notice reaches only one. Use the shared store for your host (step 2).     |

### The sync status in WordPress shows an error

The plugin's
[troubleshooting table](https://github.com/dhanukanuwan/wpdoctor-redirection-sync-for-astro#the-result-in-the-sync-status)
explains each result. The Astro server's log says more: messages from this package start with
`[redirect-sync]`, and what the site reported is in the status panel after "Said:".

If the result stays **Waiting for the report**, the site accepted the notice but its report never
reached WordPress. Its log says why: look for `couldn't be reported to WordPress`, below.

### Messages in the server log

| Message                                                                             | What to do                                                                                                                                                                                                                                                                                                        |
| ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `This site has no WordPress address to pull the rules from`                         | Set `WPDOCTOR_WORDPRESS_URL` on the server (step 3), or the `wordpressUrl` option. Until then the site redirects nothing.                                                                                                                                                                                         |
| `This site's WPDOCTOR_WORDPRESS_URL isn't the address of a WordPress site`          | Use the full address starting with `https://`, without a user name or password.                                                                                                                                                                                                                                   |
| `This site has no WPDOCTOR_SECRET of 32 bytes or more`                              | Set `WPDOCTOR_SECRET` (step 3), the same as WordPress's, and restart or redeploy.                                                                                                                                                                                                                                 |
| `WordPress refused the signed request (401 …)`                                      | The secrets differ: copy WordPress's again, with no spaces at the ends. If it names a code such as `rest_not_logged_in`, something locks WordPress's REST API: see the plugin's [Sites that lock the REST API](https://github.com/dhanukanuwan/wpdoctor-redirection-sync-for-astro#sites-that-lock-the-rest-api). |
| `WordPress has no secret set, or one shorter than 32 characters`                    | Generate the secret in WordPress (step 1).                                                                                                                                                                                                                                                                        |
| `… more than 300 seconds …` (expired or future)                                     | The secret is right, but the two servers' clocks are more than 5 minutes apart. Sync both with NTP.                                                                                                                                                                                                               |
| `Couldn't reach WordPress at …` or `WordPress didn't answer … within 6 s`           | The Astro server can't reach WordPress: check the address, DNS, firewalls, and that WordPress is up.                                                                                                                                                                                                              |
| `WordPress redirected … to …: set the WordPress URL to the address it redirects to` | Use WordPress's final address in `WPDOCTOR_WORDPRESS_URL`, such as `https://` instead of `http://`, or with `www.`.                                                                                                                                                                                               |
| `WordPress's answer from … isn't JSON`                                              | The address doesn't lead to WordPress's REST API. Check it, and for a WordPress without pretty permalinks set `restUrl`.                                                                                                                                                                                          |
| `WordPress answered 404 rest_no_route`                                              | The WPDoctor plugin isn't active on that WordPress.                                                                                                                                                                                                                                                               |
| `WordPress answered with schema …`                                                  | The plugin and this package don't match: update both to their newest versions.                                                                                                                                                                                                                                    |
| `The result of the sync couldn't be reported to WordPress, …`                       | The site has the redirects, but couldn't tell WordPress. The message after it says why: usually the same as for the lines above. `WordPress answered 404 rest_no_route` means the plugin is older than this package: update it. WordPress notifies the site again after a minute.                                 |
| `The rules could not be written to storage` / `The store couldn't be read`          | The store isn't reachable: check its binding or variables (step 2 and 3), and that it exists.                                                                                                                                                                                                                     |
| `N Redirection rules never fire on this site: with trailingSlash: …`                | Some redirects can't fire with your `trailingSlash`: see [Trailing slashes](#trailing-slashes).                                                                                                                                                                                                                   |
| `There are no redirect rules yet, and WordPress couldn't give them`                 | The first fetch failed; the message after it says why. The site tries again every 10 seconds and serves pages meanwhile.                                                                                                                                                                                          |

### A redirect doesn't happen

1. **Did the last sync succeed?** Check the sync status in WordPress, and press **Sync now**.
2. **Is the redirect enabled** in Redirection, and does it redirect to a URL? Disabled ones, and those
   counted under **Skipped** in the sync status, aren't sent.
3. **Does a page still exist at that URL?** Prerendered pages are served before the redirects.
4. **Is the URL excluded** by your `exclude` option, or under `/_astro/` or another Astro path?
5. **Is it listed under Trailing slash or Can't compile** in the sync status? Fix it as the warning
   says.
6. **Is a cache in front of the site** (a CDN, the browser) serving an older answer? Test with
   `curl -I`.

## Documentation

The full documentation is on [wpdoctor.se](https://wpdoctor.se/en/docs/redirect-sync/):

- [Install](https://wpdoctor.se/en/docs/redirect-sync/install/): both sides, from the start to a working redirect.
- Host guides: [Node](https://wpdoctor.se/en/docs/redirect-sync/hosts/node/), [Cloudflare](https://wpdoctor.se/en/docs/redirect-sync/hosts/cloudflare/),
  [Netlify](https://wpdoctor.se/en/docs/redirect-sync/hosts/netlify/) and [Vercel](https://wpdoctor.se/en/docs/redirect-sync/hosts/vercel/).
- [Astro reference](https://wpdoctor.se/en/docs/redirect-sync/astro/): the integration's options, storage and runtime API.
- [WordPress reference](https://wpdoctor.se/en/docs/redirect-sync/wordpress/): the plugin's settings, sync status and WP-CLI.
- [How it works](https://wpdoctor.se/en/docs/redirect-sync/how-it-works/), [Troubleshooting](https://wpdoctor.se/en/docs/redirect-sync/troubleshooting/) and
  [Limits and gotchas](https://wpdoctor.se/en/docs/redirect-sync/limits/).

## Report a bug, a security issue or a feature request

- **A security issue:** please don't open an issue, because issues are public. Report it privately
  with
  [Report a vulnerability](https://github.com/dhanukanuwan/astro-redirect-sync/security/advisories/new)
  on GitHub. [SECURITY.md](https://github.com/dhanukanuwan/astro-redirect-sync/blob/main/SECURITY.md)
  says what to include and what happens next.
- **A bug:** check [Troubleshooting](#troubleshooting) first. If it doesn't help,
  [open a bug report](https://github.com/dhanukanuwan/astro-redirect-sync/issues/new?template=bug_report.yml).
  The form asks for what happened, the steps that show it, your options and your versions, host and
  store. Never paste the shared secret or your store's credentials in an issue.
- **A feature request:**
  [open a feature request](https://github.com/dhanukanuwan/astro-redirect-sync/issues/new?template=feature_request.yml),
  and say what you're trying to do as well as the change you have in mind.

Not sure which repository? A problem on the Astro site (redirects that don't fire there, build
errors, the site's log messages) belongs here. A problem in WordPress (the plugin's settings screen,
its sync status, WP-CLI) belongs in
[the plugin's repository](https://github.com/dhanukanuwan/wpdoctor-redirection-sync-for-astro/issues/new/choose).
If you can't tell, open it in either, and we'll move it.

## For developers

- [`@wpdoctor/astro-redirect-sync/matcher`](https://github.com/dhanukanuwan/astro-redirect-sync/blob/main/docs/how-it-works.md#the-matcher):
  the matching on its own, with no Astro.
- [How the packages work](https://github.com/dhanukanuwan/astro-redirect-sync/blob/main/docs/how-it-works.md):
  the sync route, how the rules stay current, request signing.
- [Development](https://github.com/dhanukanuwan/astro-redirect-sync/blob/main/docs/development.md):
  setting up the repository, tests and releases.

## Licence

GPL-3.0-or-later. Copyright (C) 2026 Dhanuka Gunarathna. The matcher is derived from the Redirection
plugin by John Godley (GPL-3.0-or-later).

[Redirection](https://redirection.me/) is a plugin by John Godley, and Astro is made by the Astro
team. This project works with both, and is not made or endorsed by either.
