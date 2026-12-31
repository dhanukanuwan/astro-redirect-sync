import type { APIRoute } from 'astro';

export const prerender = false;

// Under /api, which the integration's exclude option keeps away from the rules.
export const GET: APIRoute = () => Response.json({ ok: true });
