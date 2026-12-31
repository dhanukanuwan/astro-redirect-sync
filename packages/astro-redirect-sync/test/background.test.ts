import { afterEach, describe, expect, test } from 'vitest';
import { backgroundFor } from '../src/runtime/background.js';

/** A context whose waitUntil only works as a method, as Cloudflare's ExecutionContext does. */
class Context {
	readonly #kept: Promise<unknown>[] = [];

	get kept(): Promise<unknown>[] {
		return this.#kept;
	}

	waitUntil(work: Promise<unknown>): void {
		this.#kept.push(work);
	}
}

const VERCEL = Symbol.for('@vercel/request-context');

afterEach(() => {
	// eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- Vercel's global request context, set per test
	delete (globalThis as Record<symbol, unknown>)[VERCEL];
});

describe('backgroundFor()', () => {
	test.each([
		['Cloudflare', (context: Context) => ({ cfContext: context })],
		['Netlify', (context: Context) => ({ netlify: { context } })],
		["Vercel's edge middleware", (context: Context) => ({ vercel: { edge: context } })],
	])("hands the work to %s's waitUntil, called as a method", async (_name, locals) => {
		const context = new Context();
		backgroundFor(locals(context))(Promise.resolve('done'));
		expect(context.kept).toHaveLength(1);
		expect(await context.kept[0]).toBeUndefined();
	});

	test("hands the work to Vercel's request context, for its functions", () => {
		const context = new Context();
		(globalThis as Record<symbol, unknown>)[VERCEL] = {
			get() {
				return context;
			},
		};
		backgroundFor({})(Promise.resolve());
		expect(context.kept).toHaveLength(1);
	});

	test('looks in order: Cloudflare, Netlify, Vercel edge, Vercel functions', () => {
		const [cloudflare, netlify, edge, functions] = [new Context(), new Context(), new Context(), new Context()];
		(globalThis as Record<symbol, unknown>)[VERCEL] = { get: () => functions };
		backgroundFor({ cfContext: cloudflare, netlify: { context: netlify }, vercel: { edge } })(Promise.resolve());
		backgroundFor({ netlify: { context: netlify }, vercel: { edge } })(Promise.resolve());
		backgroundFor({ vercel: { edge } })(Promise.resolve());
		backgroundFor({ vercel: {} })(Promise.resolve());
		expect([cloudflare, netlify, edge, functions].map((context) => context.kept.length)).toEqual([1, 1, 1, 1]);
	});

	test("gives waitUntil work that settles even when it fails, so it can't end the request in error", async () => {
		const context = new Context();
		backgroundFor({ cfContext: context })(Promise.reject(new Error('store down')));
		await expect(context.kept[0]).resolves.toBeUndefined();
	});

	test.each([
		['Node', { node: true }],
		['no locals', undefined],
		['locals that are not an object', 'locals'],
		['a waitUntil that is not a function', { cfContext: { waitUntil: true } }],
		['a Vercel context without get', {}],
	])('lets the work run with %s', async (_name, locals) => {
		(globalThis as Record<symbol, unknown>)[VERCEL] = { get: 'not a function' };
		let ran = false;
		backgroundFor(locals)(
			Promise.resolve().then(() => {
				ran = true;
			}),
		);
		// A failure must not surface as an unhandled rejection either.
		backgroundFor(locals)(Promise.reject(new Error('store down')));
		await Promise.resolve();
		await Promise.resolve();
		expect(ran).toBe(true);
	});

	test("treats a getter that throws, as Cloudflare's removed locals.runtime does, as no waitUntil", () => {
		const locals = {
			get cfContext(): never {
				throw new Error('Astro.locals.runtime was removed in Astro v6');
			},
		};
		expect(() => {
			backgroundFor(locals)(Promise.resolve());
		}).not.toThrow();
	});
});
