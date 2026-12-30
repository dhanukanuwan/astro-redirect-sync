import { describe, expect, test } from 'vitest';
import { redirectionOverride, redirectionZip } from '../lib/wp-env-override.mjs';

const base = {
	core: 'https://wordpress.org/wordpress-7.2.zip',
	plugins: ['./wordpress/example-plugin', 'https://downloads.wordpress.org/plugin/redirection.5.10.1.zip'],
	config: { WP_DEBUG: true },
};

describe('Redirection downloads', () => {
	test('a release has its own zip', () => {
		expect(redirectionZip('5.9.0')).toBe('https://downloads.wordpress.org/plugin/redirection.5.9.0.zip');
		expect(redirectionZip('5.9')).toBe('https://downloads.wordpress.org/plugin/redirection.5.9.zip');
	});

	test('latest is the newest release', () => {
		expect(redirectionZip('latest')).toBe('https://downloads.wordpress.org/plugin/redirection.zip');
	});

	test.each(['5', 'v5.9.0', '5.9.0/../../x', ''])('"%s" is refused', (version) => {
		expect(() => redirectionZip(version)).toThrow('is not a Redirection release');
	});
});

describe('the override', () => {
	test('swaps the Redirection release and keeps every other plugin and setting', () => {
		expect(redirectionOverride(base, { version: '5.9.0' })).toEqual({
			plugins: ['./wordpress/example-plugin', 'https://downloads.wordpress.org/plugin/redirection.5.9.0.zip'],
			config: { WP_DEBUG: true },
		});
	});

	test('turns on the refactored code tree when asked', () => {
		expect(redirectionOverride(base, { version: '5.10.1', refactor: true }).config).toEqual({
			WP_DEBUG: true,
			REDIRECTION_REFACTOR: true,
		});
	});

	test('leaves the refactored code tree off when the base turns it on', () => {
		const withRefactor = { ...base, config: { ...base.config, REDIRECTION_REFACTOR: true } };
		expect(redirectionOverride(withRefactor, { version: '5.10.1' }).config).toEqual({ WP_DEBUG: true });
	});

	test('replaces "latest" too', () => {
		const latest = { plugins: ['https://downloads.wordpress.org/plugin/redirection.zip'] };
		expect(redirectionOverride(latest, { version: '5.10.1' })).toEqual({
			plugins: ['https://downloads.wordpress.org/plugin/redirection.5.10.1.zip'],
			config: {},
		});
	});

	test('fails when the base does not install Redirection from wordpress.org', () => {
		expect(() => redirectionOverride({ plugins: ['./redirection'] }, { version: '5.9.0' })).toThrow(
			'does not install Redirection',
		);
		expect(() => redirectionOverride({}, { version: '5.9.0' })).toThrow('does not install Redirection');
	});
});
