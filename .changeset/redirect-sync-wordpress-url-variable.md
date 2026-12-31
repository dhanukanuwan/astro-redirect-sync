---
'@wpdoctor/astro-redirect-sync': minor
---

`wordpressUrl` is optional. Without it, the site reads the WordPress site's address from the server environment variable `WPDOCTOR_WORDPRESS_URL` at runtime, which the integration declares, so each environment can point at its own WordPress without a rebuild. Until it has one, the site serves its pages, redirects nothing, and the sync route answers 502, naming the variable. `redirectSync()` with no options, as `astro add @wpdoctor/astro-redirect-sync` writes it, now builds. `WORDPRESS_URL_VARIABLE` is exported.
