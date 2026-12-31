# Example: Astro on Node

An Astro 7 site with the Node adapter and `@wpdoctor/astro-redirect-sync`, keeping its rules in
memory (`memory()`). The e2e suite runs against it (`pnpm e2e node` in the repository's root).

- `astro.config.mjs`: the integration, with the WordPress address and `exclude: ['/api']`.
- `src/pages/index.astro`: a page rendered on demand that asks `isRedirected()` about its links.
- `src/pages/404.astro`: the 404 page. The integration renders it on demand, so that redirects
  also reach paths no page answers.
- `src/pages/api/status.ts`: an endpoint under `/api`, which no rule redirects.

One Node process keeps the rules in its memory, and the notify from WordPress reaches that process.
With several processes or machines, use a shared store, such as `redis()` or `upstash()`.

## Run it

From the repository's root, with the e2e WordPress (`.wp-env.e2e.json`):

```sh
pnpm install && pnpm build
pnpm e2e:plugin                                  # the WordPress plugin, into e2e/.plugin
pnpm wp-env --config=.wp-env.e2e.json start      # WordPress on http://localhost:8892
pnpm wp-env --config=.wp-env.e2e.json run cli wp redirection database install
pnpm wp-env --config=.wp-env.e2e.json run cli wp option update wpdoctor_frontends '["http://node.localhost:4321"]' --format=json
pnpm --dir examples/astro-node build
cd examples/astro-node
WPDOCTOR_SECRET=e2e-secret-not-for-production-0123456789abcdef0123456789abcdef pnpm start
```

Then add a redirect in WordPress (http://localhost:8892/wp-admin/tools.php?page=redirection.php,
admin / password) and open it on http://localhost:4321. WordPress reaches the site at
`node.localhost`, which `e2e/wordpress/frontends.php` sends to this machine. On Linux, start the
site with `HOST=0.0.0.0` so that Docker's containers can reach it.

To use the example with your own WordPress, change `wordpressUrl` in `astro.config.mjs`, and give
the site the secret your WordPress has.
