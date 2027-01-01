# Security policy

## Report a vulnerability privately

Please don't report a security issue in a public issue, pull request or discussion: anyone can read
those before a fix is out.

1. Open this repository's **Security** tab and press **Report a vulnerability**, or go straight to
   [the report form](https://github.com/dhanukanuwan/astro-redirect-sync/security/advisories/new).
2. Describe:
   - what the issue is, and what an attacker could do with it;
   - what the attacker needs first: the shared secret, access to the site's store or to the network
     between the two sites, or nothing;
   - the steps, or a proof of concept, that show it;
   - the versions of the packages and of Astro, the adapter or host, and the store the site uses,
     and the WordPress plugin's version if it's involved.

Don't include a real shared secret, store credentials or other data from a live site.

## What happens next

We reply in the report, where only you and the maintainers can read it. While we work on a fix we
keep you updated, and we agree with you when the issue is made public. Once the fixed versions are
on npm, the advisory is published, crediting you unless you'd rather not be named.

## Supported versions

Fixes go into new versions on npm. Until version 1.0, only the newest version of each package gets
them, so update to it.

## Which repository

- **The Astro packages** (`@wpdoctor/astro-redirect-sync` and `@wpdoctor/astro-redirect-sync-core`):
  report it here.
- **The WordPress plugin:** report it in
  [wpdoctor-redirection-sync-for-astro](https://github.com/dhanukanuwan/wpdoctor-redirection-sync-for-astro/security/advisories/new).
- **Both, or you can't tell:** report it in either repository, and we handle both sides.
- **Astro or Redirection themselves:** report it to their developers, not here.
