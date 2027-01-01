---
'@wpdoctor/astro-redirect-sync-core': patch
---

The WordPress client has `post(route, body)`: it sends a JSON body with `POST`, signed over the body, with the same timeout and retry as `get()`, and gives `{ status, data }` for any 2xx answer. Any other status throws a `WordPressError` with WordPress's error code.
