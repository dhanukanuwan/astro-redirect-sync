---
'@wpdoctor/astro-redirect-sync-core': minor
---

Add the `netlifyBlobs()` storage adapter, for a Netlify Blobs store from `getStore()`. Every read is strongly consistent, so an instance never acts on an old version key.
