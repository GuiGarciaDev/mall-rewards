import 'reflect-metadata';
import { loadIdentityConfig } from './infra/config';
import { createIdentityApp } from './infra/create-app';

async function bootstrap(): Promise<void> {
  const config = loadIdentityConfig();
  const app = await createIdentityApp(config);
  await app.listen(config.port, '0.0.0.0');
}

bootstrap().catch((error: unknown) => {
  process.stderr.write(`identity failed to start: ${String(error)}\n`);
  process.exit(1);
});
