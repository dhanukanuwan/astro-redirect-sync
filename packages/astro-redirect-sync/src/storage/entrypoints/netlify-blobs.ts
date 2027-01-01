/**
 * The module behind `netlifyBlobs({ name })`: a store of the site's Netlify Blobs. Netlify gives
 * functions and edge functions the credentials, so the config holds only the store's name.
 */
import { getStore } from '@netlify/blobs';
import { netlifyBlobs } from '@wpdoctor/astro-redirect-sync-core';
import type { StorageFactory } from '../descriptor.js';

export interface NetlifyBlobsConfig {
	name: string;
}

const createNetlifyBlobs: StorageFactory<NetlifyBlobsConfig> = ({ name }) =>
	netlifyBlobs(getStore({ name, consistency: 'strong' }));

export default createNetlifyBlobs;
