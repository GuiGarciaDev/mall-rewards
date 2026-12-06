import { tracing } from './tracing';
import 'reflect-metadata';
import { installGracefulShutdown } from '@mall/http';
import { createLogger } from '@mall/logger';
import { loadIdentityConfig } from './infra/config';
import { createIdentityApp } from './infra/create-app';

async function bootstrap(): Promise<void> {
  const config = loadIdentityConfig();
  const logger = createLogger({ service: 'identity', level: config.logLevel });
  const app = await createIdentityApp(config, { logger });
  installGracefulShutdown(app, { logger, afterClose: () => tracing.shutdown() });
  await app.listen(config.port, '0.0.0.0');
}

bootstrap().catch((error: unknown) => {
  process.stderr.write(`identity failed to start: ${String(error)}
`);
  process.exit(1);
});
