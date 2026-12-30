import { describe, expect, test } from 'vitest';
import { pinnedRelease, PLUGIN_INFO_URL, releaseFromInfo } from '../lib/redirection-releases.mjs';

describe('the newest release', () => {
	test('asks wordpress.org about redirection, without the long fields', () => {
		const url = new URL(PLUGIN_INFO_URL);
		expect(url.origin).toBe('https://api.wordpress.org');
		expect(url.searchParams.get('action')).toBe('plugin_information');
		expect(url.searchParams.get('request[slug]')).toBe('redirection');
		expect(url.searchParams.get('request[fields][versions]')).toBe('0');
	});

	test.each(['5.10.1', '6.0', '12.3.45'])('%s is a release', (version) => {
		expect(releaseFromInfo({ slug: 'redirection', version })).toBe(version);
		expect(releaseFromInfo({ version })).toBe(version);
	});

	test.each([
		['no answer', null],
		['an error answer', { error: 'Plugin not found.' }],
		['a number', { version: 5.1 }],
		['trunk', { version: 'trunk' }],
		['a pre-release', { version: '5.11.0-beta1' }],
		['a path', { version: '5.10.1/../x' }],
	])('%s is refused', (_name, info) => {
		expect(() => releaseFromInfo(info)).toThrow('no release number');
	});

	test('an answer about another plugin is refused', () => {
		expect(() => releaseFromInfo({ slug: 'other', version: '1.0.0' })).toThrow('"other", not redirection');
	});
});

describe('the pinned release', () => {
	test('is read from the Redirection zip in .wp-env.json', () => {
		const base = {
			plugins: ['./wordpress/plugin', 'https://downloads.wordpress.org/plugin/redirection.5.10.1.zip'],
		};
		expect(pinnedRelease(base)).toBe('5.10.1');
	});

	test('is null for the newest release, another plugin, or no plugins', () => {
		expect(pinnedRelease({ plugins: ['https://downloads.wordpress.org/plugin/redirection.zip'] })).toBeNull();
		expect(pinnedRelease({ plugins: ['https://downloads.wordpress.org/plugin/other.1.0.zip', 7] })).toBeNull();
		expect(pinnedRelease({})).toBeNull();
	});
});
