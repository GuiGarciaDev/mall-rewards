import 'reflect-metadata';
import { loadRewardsConfig } from './infra/config';
import { createRewardsApp } from './infra/create-app';

async function bootstrap(): Promise<void> {
  const config = loadRewardsConfig();
  const app = await createRewardsApp(config);
  await app.listen(config.port, '0.0.0.0');
}

bootstrap().catch((error: unknown) => {
  process.stderr.write(`rewards failed to start: ${String(error)}\n`);
  process.exit(1);
});
