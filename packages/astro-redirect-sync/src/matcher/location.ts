/**
 * What WordPress does to every redirect target.
 */
import { urlEncode } from './php.js';

/**
 * `wp_sanitize_redirect()`, which `wp_redirect()` applies to every `Location`:
 * spaces and non-ASCII characters escaped, any other character outside its
 * allowed set removed, and no escaped line breaks.
 */
export function sanitizeLocation(location: string): string {
	let clean = location
		.replaceAll(' ', '%20')
		.replace(/[\u0080-\uffff]+/g, (text) => urlEncode(text))
		.replace(/[^a-z0-9\-~+_.?#=&;,/:%!*[\]()@]/gi, '');

	let previous: string;
	do {
		previous = clean;
		clean = clean.replace(/%0[da]/gi, '');
	} while (clean !== previous);

	return clean;
}
