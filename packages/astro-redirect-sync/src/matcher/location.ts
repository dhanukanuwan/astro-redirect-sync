/**
 * What WordPress does to every redirect target.
 */
import { urlEncode } from './php.js';

/**
 * `wp_sanitize_redirect()`, which `wp_redirect()` applies to every `Location`:
 * spaces and valid UTF-8 characters escaped, any other character outside its
 * allowed set removed, and no escaped line breaks. A raw byte that isn't part
 * of valid UTF-8 (escaped as U+DC80–U+DCFF, see php.ts) is removed too, since
 * WordPress only escapes valid sequences.
 */
export function sanitizeLocation(location: string): string {
	let clean = location
		.replaceAll(' ', '%20')
		.replace(/[^\0-\x7f\udc80-\udcff]+/gu, (text) => urlEncode(text))
		.replace(/[^a-z0-9\-~+_.?#=&;,/:%!*[\]()@]/gi, '');

	let previous: string;
	do {
		previous = clean;
		clean = clean.replace(/%0[da]/gi, '');
	} while (clean !== previous);

	return clean;
}
