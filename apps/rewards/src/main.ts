import { tracing } from './tracing';
import 'reflect-metadata';
import { installGracefulShutdown } from '@mall/http';
import { createLogger } from '@mall/logger';
import { loadRewardsConfig } from './infra/config';
import { createRewardsApp } from './infra/create-app';

async function bootstrap(): Promise<void> {
  const config = loadRewardsConfig();
  const logger = createLogger({ service: 'rewards', level: config.logLevel });
  const app = await createRewardsApp(config, { logger });
  installGracefulShutdown(app, { logger, afterClose: () => tracing.shutdown() });
  await app.listen(config.port, '0.0.0.0');
}

bootstrap().catch((error: unknown) => {
  process.stderr.write(`rewards failed to start: ${String(error)}
`);
  process.exit(1);
});
