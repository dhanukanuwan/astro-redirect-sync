/**
 * Stands in for workerd's `cloudflare:workers` in tests (vitest.config.ts aliases it here). Tests
 * put the bindings they need on `env`.
 */
export const env: Record<string, unknown> = {};
