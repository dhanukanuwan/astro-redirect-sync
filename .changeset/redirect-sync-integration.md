---
'@wpdoctor/astro-redirect-sync': minor
---

The Astro integration: `redirectSync({ wordpressUrl, storage, ... })` as the package's default export. It declares `WPDOCTOR_SECRET` as an optional server secret, injects the sync route that the WordPress plugin notifies (`POST /_wpdoctor/redirect-sync`, or `syncPath`), and adds the redirect middleware before the site's unless `middleware: false`. Its options are checked when the config loads, and a site without an adapter gets a warning instead of a route.

New entry points:

- `@wpdoctor/astro-redirect-sync/runtime`: `redirectMiddleware()`, with `transformLocation`, `exclude`, `redirectBy` and `forwardQueryOnMiss`, for a site that places the middleware itself, and `redirectFor()`, `isRedirected()` and `getRedirectIndex()` for sitemaps and alternate links.
- `@wpdoctor/astro-redirect-sync/matcher`: the matcher, which needs no Astro. The package's main entry no longer exports it.
