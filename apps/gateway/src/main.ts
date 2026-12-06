import { tracing } from './tracing';
import 'reflect-metadata';
import { installGracefulShutdown } from '@mall/http';
import { createLogger } from '@mall/logger';
import { loadGatewayConfig } from './infra/config';
import { createGatewayApp } from './infra/create-app';

async function bootstrap(): Promise<void> {
  const config = loadGatewayConfig();
  const logger = createLogger({ service: 'gateway', level: config.logLevel });
  const app = await createGatewayApp(config, { logger });
  installGracefulShutdown(app, { logger, afterClose: () => tracing.shutdown() });
  await app.listen(config.port, '0.0.0.0');
}

bootstrap().catch((error: unknown) => {
  process.stderr.write(`gateway failed to start: ${String(error)}
`);
  process.exit(1);
});
