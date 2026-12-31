/**
 * The sync route, which the integration injects at `syncPath` with `prerender: false`. It answers
 * every method, so that anything but POST gets 405 rather than Astro's 404.
 */
import type { APIRoute } from 'astro';
import { runtime } from '../runtime/instance.js';

export const prerender = false;

export const ALL: APIRoute = ({ request, locals }) => runtime.sync(request, locals);
