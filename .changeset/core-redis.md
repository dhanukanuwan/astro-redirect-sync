---
'@wpdoctor/astro-wp-core': minor
---

Add the `redis()` storage adapter. It takes a client from `redis` (node-redis), `ioredis` or `@upstash/redis`, keeps a client's `keyPrefix` so sites can share a database, and refuses an Upstash client that would parse JSON in values.
