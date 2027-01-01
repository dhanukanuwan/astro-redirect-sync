---
'@wpdoctor/astro-redirect-sync': patch
---

The build warns when a site on Cloudflare, Netlify or Vercel keeps its rules in `memory()`, the default, and names the shared store that suits the host. Those hosts run a site in many instances, and WordPress's notify reaches only one: the others kept the rules they had until they restarted. `astro add` leaves the integration on `memory()`, so such a site got no store without a word. With `pollInterval` set, every instance checks WordPress itself, and there is no warning.
