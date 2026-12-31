import { defineMiddleware, sequence } from 'astro:middleware';
import { redirectMiddleware } from '@wpdoctor/astro-redirect-sync/runtime';

/** A gate of the site's own, before the redirects. */
const gate = defineMiddleware((context, next) =>
	context.url.pathname === '/gated' ? new Response('gated', { status: 403 }) : next(),
);

export const onRequest = sequence(
	gate,
	redirectMiddleware({
		transformLocation: (location) => (location.startsWith('/') ? `https://www.example.com${location}` : location),
	}),
);
