---
'@wpdoctor/astro-redirect-sync-core': minor
---

Add the `unstorage()` storage adapter, for any unstorage driver, such as those behind Astro's session drivers. It encodes keys so a driver can't rewrite them, and refuses values a driver parses.
