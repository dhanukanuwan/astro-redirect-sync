/** The middleware the integration adds before the site's (`order: 'pre'`) unless `middleware: false`. */
import { runtime } from '../runtime/instance.js';

export const onRequest = runtime.redirectMiddleware();
