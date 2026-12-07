import { tracing } from './tracing';
import 'reflect-metadata';
import { installGracefulShutdown } from '@mall/http';
import { createLogger } from '@mall/logger';
import { loadWalletConfig } from './infra/config';
import { createWalletApp } from './infra/create-app';

async function bootstrap(): Promise<void> {
  const config = loadWalletConfig();
  const logger = createLogger({ service: 'wallet', level: config.logLevel });
  const app = await createWalletApp(config, { logger });
  installGracefulShutdown(app, { logger, afterClose: () => tracing.shutdown() });
  await app.listen(config.port, '0.0.0.0');
}

bootstrap().catch((error: unknown) => {
  process.stderr.write(`wallet failed to start: ${String(error)}
`);
  process.exit(1);
});
