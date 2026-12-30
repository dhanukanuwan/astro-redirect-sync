---
'@wpdoctor/astro-redirect-sync': patch
---

Match escapes that aren't UTF-8, such as old Latin-1 links (`/caf%E9`), as Redirection does: the matcher now keeps each byte instead of leaving the escape as written, so these rules and requests get Redirection's answer. Two smaller fixes from the same checks: a rule whose target is `0` no longer redirects, since Redirection treats it as empty, and a target that WordPress cleans down to nothing now redirects with an empty location, as WordPress does, instead of not redirecting.
