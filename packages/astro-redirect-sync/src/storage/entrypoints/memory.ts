/**
 * The module behind `memory()`: a store in this server's memory.
 */
import { memory } from '@wpdoctor/astro-redirect-sync-core';
import type { StorageFactory } from '../descriptor.js';

const createMemory: StorageFactory = () => memory();

export default createMemory;
