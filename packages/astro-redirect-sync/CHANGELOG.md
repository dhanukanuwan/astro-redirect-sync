# @wpdoctor/astro-redirect-sync

## 0.1.2

### Patch Changes

- [#30](https://github.com/dhanukanuwan/astro-redirect-sync/pull/30) [`475fb0f`](https://github.com/dhanukanuwan/astro-redirect-sync/commit/475fb0f2e1db15576d4c60734ce4d1cb01dd332e) Thanks [@dhanukanuwan](https://github.com/dhanukanuwan)! - The package now has the `seo` keyword, so the Astro integrations library lists it under Performance + SEO instead of Uncategorized.

## 0.1.1

### Patch Changes

- [#28](https://github.com/dhanukanuwan/astro-redirect-sync/pull/28) [`06a17ce`](https://github.com/dhanukanuwan/astro-redirect-sync/commit/06a17ce70c865a2994bbe8f9d3fee3f20e6da736) Thanks [@dhanukanuwan](https://github.com/dhanukanuwan)! - The package's homepage on npm is now the documentation, https://wpdoctor.se/en/docs/redirect-sync/, instead of the WPDoctor front page.
- Updated dependencies [[`06a17ce`](https://github.com/dhanukanuwan/astro-redirect-sync/commit/06a17ce70c865a2994bbe8f9d3fee3f20e6da736)]:
  - @wpdoctor/astro-redirect-sync-core@0.1.1

## 0.1.0

### Minor Changes

- [#26](https://github.com/dhanukanuwan/astro-redirect-sync/pull/26) [`c4454a2`](https://github.com/dhanukanuwan/astro-redirect-sync/commit/c4454a20e7eb1defeac1bc1409b18cc8a1f4c1e5) Thanks [@dhanukanuwan](https://github.com/dhanukanuwan)! - First release. The Astro integration applies the redirects you manage in WordPress's [Redirection](https://redirection.me/) plugin in the site's middleware, before your pages run, with the same match, target and status as in WordPress. With the WordPress plugin [WPDoctor Redirection Sync for Astro](https://github.com/dhanukanuwan/wpdoctor-redirection-sync-for-astro), every change in Redirection reaches the site within about a minute, with no rebuild and no deploy: WordPress sends a signed notice to the sync route, and the site fetches the rules and keeps them in memory, Cloudflare KV, Redis, Upstash Redis, Netlify Blobs or a store of your own. It runs on Node, Cloudflare, Netlify and Vercel with Astro 7, and `npx astro add @wpdoctor/astro-redirect-sync` sets it up. `@wpdoctor/astro-redirect-sync/runtime` also gives your own code `isRedirected()` and `redirectFor()`, for sitemaps and alternate links. See [the documentation](https://wpdoctor.se/en/docs/redirect-sync/).

### Patch Changes

- Updated dependencies [[`c4454a2`](https://github.com/dhanukanuwan/astro-redirect-sync/commit/c4454a20e7eb1defeac1bc1409b18cc8a1f4c1e5)]:
  - @wpdoctor/astro-redirect-sync-core@0.1.0
