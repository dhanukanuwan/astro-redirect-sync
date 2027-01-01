# Astro Redirect Sync

Astro packages that apply the redirects from WordPress's [Redirection](https://redirection.me/)
plugin on a headless Astro site. Published by [WPDoctor](https://wpdoctor.se/).

They do only this. They work only with the Redirection plugin and the WPDoctor Redirection Sync for
Astro plugin, and they aren't a toolkit for headless WordPress in general: posts, pages, menus and
everything else still come from your own code.

**Status:** in development. Nothing is released yet.

## Why this exists

When WordPress is headless, visitors never reach it: an Astro site shows the pages. So the redirects
editors make in WordPress's [Redirection](https://redirection.me/) plugin stop working, and old links
end in a 404. The usual fix, copying the rules into the Astro site's code or the host's config, means
every change waits for a developer and a deploy.

These packages, with the WordPress plugin
[WPDoctor Redirection Sync for Astro](https://github.com/dhanukanuwan/wpdoctor-redirection-sync-for-astro),
keep Redirection's redirects working on the Astro site. Editors keep managing them in WordPress, and
the Astro site applies each change within about a minute, with no rebuild and no deploy.

## The packages

| Package                                                                   | What it is                                                                               |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| [`@wpdoctor/astro-redirect-sync`](packages/astro-redirect-sync)           | The Astro integration that applies Redirection's redirects. **Start here.**              |
| [`@wpdoctor/astro-redirect-sync-core`](packages/astro-redirect-sync-core) | Shared code the integration uses. Install it yourself only to build a store of your own. |

## Get started

1. Set up the WordPress side:
   [the plugin's install guide](https://github.com/dhanukanuwan/wpdoctor-redirection-sync-for-astro#install-and-set-up).
2. Set up the Astro side:
   [`@wpdoctor/astro-redirect-sync`'s install guide](packages/astro-redirect-sync#install-and-set-up),
   with step-by-step instructions for Node, Cloudflare, Netlify and Vercel, and a troubleshooting
   section.

## Report a bug, a security issue or a feature request

- **A security issue:** please don't open an issue, because issues are public. Report it privately
  under this repository's **Security** tab, with **Report a vulnerability**
  ([the report form](https://github.com/dhanukanuwan/astro-redirect-sync/security/advisories/new)).
  [SECURITY.md](SECURITY.md) says what to include and what happens next.
- **A bug:** check the
  [troubleshooting section](packages/astro-redirect-sync#troubleshooting) first. If it doesn't
  help,
  [open a bug report](https://github.com/dhanukanuwan/astro-redirect-sync/issues/new?template=bug_report.yml).
  Never paste the shared secret or your store's credentials in an issue.
- **A feature request:**
  [open a feature request](https://github.com/dhanukanuwan/astro-redirect-sync/issues/new?template=feature_request.yml),
  and say what you're trying to do as well as the change you have in mind.

A problem on the Astro site belongs here, and a problem in WordPress (the plugin's settings screen,
its sync status, WP-CLI) in
[the plugin's repository](https://github.com/dhanukanuwan/wpdoctor-redirection-sync-for-astro/issues/new/choose).
If you can't tell, open it in either, and we'll move it.

## For developers

- [docs/development.md](docs/development.md): setting up the repository, the test suites (parity with
  Redirection, e2e, benchmark) and releases.
- [docs/how-it-works.md](docs/how-it-works.md): how the rules stay current, the sync route, request
  signing, the WordPress client and the matcher.
- [contract/README.md](contract/README.md): what the plugin and the packages exchange, with the test
  data both sides are held to.
- [CONTRIBUTING.md](CONTRIBUTING.md): how changes are made and when they are done.

## Licence

GPL-3.0-or-later. Copyright (C) 2026 Dhanuka Gunarathna. See [LICENSE](LICENSE).
