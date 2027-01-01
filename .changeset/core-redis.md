---
'@wpdoctor/astro-redirect-sync-core': minor
---

Add the `redis()` storage adapter. It takes a client from `redis` (node-redis), `ioredis` or `@upstash/redis`, and refuses an Upstash client that would parse JSON in values. A `keyPrefix`, given to `redis()` or set on a node-redis or ioredis client, lets sites share a database.
