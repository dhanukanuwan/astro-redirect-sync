# Example: Astro on Cloudflare Workers

An Astro 7 site with the Cloudflare adapter and `@wpdoctor/astro-redirect-sync`, keeping its rules
in Workers KV (`cloudflareKV({ binding: 'REDIRECTS' })`). The e2e suite runs against it in workerd,
through `astro preview` (`pnpm e2e cloudflare` in the repository's root).

- `astro.config.mjs`: the integration, with the WordPress address, the KV binding and
  `exclude: ['/api']`.
- `cloudflare.config.ts`: the Worker's bindings, which adapter 15 reads from this file: the
  `REDIRECTS` namespace and the `WPDOCTOR_SECRET` secret.
- `src/pages/`: the same pages as the Node example. The integration renders the 404 page on
  demand, so that redirects also reach paths no page answers.

Every isolate keeps the rules in memory and checks the KV namespace's version at most every 30
seconds (`checkInterval`). The notify from WordPress reaches one isolate, which writes the rules to
KV and uses them at once; the others pick them up at their next check. An isolate that sees the new
version before its rules have reached its location keeps the rules it has until they arrive.

## Run it

From the repository's root, with the e2e WordPress (`.wp-env.e2e.json`):

```sh
pnpm install && pnpm build
pnpm e2e:plugin                                  # the WordPress plugin, into e2e/.plugin
pnpm wp-env --config=.wp-env.e2e.json start      # WordPress on http://localhost:8892
pnpm wp-env --config=.wp-env.e2e.json run cli wp redirection database install
pnpm wp-env --config=.wp-env.e2e.json run cli wp option update wpdoctor_frontends '["http://cloudflare.localhost:4322"]' --format=json
cd examples/astro-cloudflare
printf 'WPDOCTOR_SECRET=e2e-secret-not-for-production-0123456789abcdef0123456789abcdef\n' > .dev.vars
pnpm build && pnpm preview --port 4322
```

Then add a redirect in WordPress (http://localhost:8892/wp-admin/tools.php?page=redirection.php,
admin / password) and open it on http://localhost:4322. WordPress reaches the site at
`cloudflare.localhost`, which `e2e/wordpress/frontends.php` sends to this machine. On Linux, add
`--host 0.0.0.0` so that Docker's containers can reach it. The local KV namespace is kept in
`.cloudflare/state`.

To use the example with your own WordPress, change `wordpressUrl` in `astro.config.mjs`, and give
the Worker the secret your WordPress has.
