// The redirects, placed by the site, with an X-Redirect-By of its own.
import { redirectMiddleware } from '@wpdoctor/astro-redirect-sync/runtime';

export const onRequest = redirectMiddleware({ redirectBy: 'smoke' });
