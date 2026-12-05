import 'reflect-metadata';
import { loadWalletConfig } from './infra/config';
import { createWalletApp } from './infra/create-app';

async function bootstrap(): Promise<void> {
  const config = loadWalletConfig();
  const app = await createWalletApp(config);
  await app.listen(config.port, '0.0.0.0');
}

bootstrap().catch((error: unknown) => {
  process.stderr.write(`wallet failed to start: ${String(error)}\n`);
  process.exit(1);
});
