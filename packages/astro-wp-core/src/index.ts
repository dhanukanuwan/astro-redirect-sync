/**
 * @wpdoctor/astro-wp-core
 *
 * Shared core for WPDoctor's Astro integrations for headless WordPress: request signing, the
 * WordPress client and the storage interface with its adapters. It uses only web APIs (Web
 * Crypto, `fetch`), so it runs on Node, Workers and Deno.
 */
export {
	MIN_SECRET_LENGTH,
	SIGNATURE_HEADER,
	SIGNATURE_WINDOW,
	TIMESTAMP_HEADER,
	isUsableSecret,
	sign,
	signature,
	signingMessage,
	verify,
	type ReceivedRequest,
	type SignatureHeaders,
	type SigningRequest,
	type Verification,
} from './signing.js';
