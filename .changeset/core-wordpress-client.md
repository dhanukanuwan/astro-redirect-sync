---
'@wpdoctor/astro-redirect-sync-core': minor
---

Add `wordpressClient()`, which reads the WordPress plugin's REST routes: signed with the shared secret or sent with an Application Password, with `If-None-Match`, a timeout that covers the body, and one retry after a timeout, a failed connection or a 5xx answer. It refuses a payload of another schema. Failures throw a `WordPressError` that says what happened, such as WordPress refusing the signature because the two servers' clocks differ.
