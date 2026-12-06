import { startTracing } from '@mall/observability';

/** Imported first by main.ts: the instrumentations patch the modules as they are loaded. */
export const tracing = startTracing('purchases');
