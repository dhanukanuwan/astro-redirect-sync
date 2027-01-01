---
'@wpdoctor/astro-redirect-sync': patch
---

Each sync reports the Redirection rules that the site's `trailingSlash` setting keeps from ever firing, instead of leaving them to fail without a word. With `'always'` or `'never'`, Astro redirects a path it spells otherwise before the middleware runs. A rule whose "Ignore trailing slashes" is off, with a source such as `/old-page` on an `'always'` site, then never matches, though it works in WordPress. The sync's report to WordPress lists such rules in `trailingSlash.unreachable`, for the WordPress plugin's status panel, and the site logs a warning that names them and says how to fix them. The README has a new section on trailing slashes.
