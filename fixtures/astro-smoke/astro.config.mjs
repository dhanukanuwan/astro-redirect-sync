// The redirect-sync integration is added here once it exists (task A12). Until then the page
// imports the packages directly.
import { defineConfig } from 'astro/config';

export default defineConfig({
	telemetry: false,
});
