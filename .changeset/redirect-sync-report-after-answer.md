---
'@wpdoctor/astro-redirect-sync': patch
---

The sync route answers WordPress's notify at once with 202 and the notify's ID, then pulls the rules, stores them and uses them in the background (the platform's `waitUntil`), and reports the result to WordPress with a signed `POST wpdoctor/v1/redirects/report`. Before, it answered only once the rules were stored, so one of WordPress's PHP workers waited while the site asked WordPress for the rules with another: on a site with two workers, two changes within a second or so left both waiting until the requests timed out, and the sites stayed behind until WordPress retried a minute later. A body that isn't a notify with its ID gets 400, and a site with no usable WordPress address still gets 502 at once. A failed sync is logged too, and so is a report that fails, except one WordPress refuses as stale.
