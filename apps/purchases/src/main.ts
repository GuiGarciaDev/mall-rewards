import { tracing } from './tracing';
import 'reflect-metadata';
import { installGracefulShutdown } from '@mall/http';
import { createLogger } from '@mall/logger';
import { loadPurchasesConfig } from './infra/config';
import { createPurchasesApp } from './infra/create-app';

async function bootstrap(): Promise<void> {
  const config = loadPurchasesConfig();
  const logger = createLogger({ service: 'purchases', level: config.logLevel });
  const app = await createPurchasesApp(config, { logger });
  installGracefulShutdown(app, { logger, afterClose: () => tracing.shutdown() });
  await app.listen(config.port, '0.0.0.0');
}

bootstrap().catch((error: unknown) => {
  process.stderr.write(`purchases failed to start: ${String(error)}
`);
  process.exit(1);
});
