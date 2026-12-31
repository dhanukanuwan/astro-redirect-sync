---
'@wpdoctor/astro-redirect-sync': patch
---

The integration renders the site's 404 page on demand, and says so in the build. Astro serves a prerendered 404 page as a file, without middleware, to every request that no page answers, so URLs that no longer exist, the ones WordPress redirects most, were never redirected.
