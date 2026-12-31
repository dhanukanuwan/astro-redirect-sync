---
'@wpdoctor/astro-redirect-sync': minor
---

Add the values of the integration's `storage` option: `memory()`, `cloudflareKV({ binding })`, `netlifyBlobs()`, `redis()`, `upstash()` and `unstorage()` for Astro's session drivers, or a module of the site's own. Each names the module that makes the store in the server, and none holds credentials: they are read from the environment at runtime.
