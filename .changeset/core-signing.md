---
'@wpdoctor/astro-redirect-sync-core': minor
---

Add `sign()` and `verify()`, the request signature shared with the WordPress plugin, on Web Crypto only so they run on Node, Workers and Deno. `verify()` compares in constant time and tells a clock difference (`expired`, `future`) apart from a wrong signature (`bad-signature`). `isUsableSecret()` checks a secret's length as the plugin does.
