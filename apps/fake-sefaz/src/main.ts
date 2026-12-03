import { SystemClock } from '@mall/kernel';
import { createLogger } from '@mall/logger';
import { buildSeedInvoices } from './domain/seed';
import { InvoiceRegistry } from './domain/invoice-registry';
import { loadFakeSefazConfig } from './infra/config';
import { createFakeSefazApp } from './infra/create-app';
import seed from './seed/invoices.json';

const SHUTDOWN_TIMEOUT_MS = 10_000;

function start(): void {
  const config = loadFakeSefazConfig();
  const logger = createLogger({ service: 'fake-sefaz', level: config.logLevel });
  const clock = new SystemClock();
  const registry = new InvoiceRegistry(() => buildSeedInvoices(seed, clock.now()));
  const app = createFakeSefazApp({ behavior: config.behavior, registry, random: Math.random });

  const server = app.listen(config.port, '0.0.0.0', () => {
    logger.info({ port: config.port, invoices: registry.list().length }, 'fake-sefaz listening');
  });

  process.once('SIGTERM', () => {
    server.close(() => process.exit(0));
    server.closeAllConnections();
    setTimeout(() => process.exit(1), SHUTDOWN_TIMEOUT_MS).unref();
  });
}

try {
  start();
} catch (error: unknown) {
  process.stderr.write(`fake-sefaz failed to start: ${String(error)}\n`);
  process.exit(1);
}
