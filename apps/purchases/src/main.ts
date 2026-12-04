import 'reflect-metadata';
import { loadPurchasesConfig } from './infra/config';
import { createPurchasesApp } from './infra/create-app';

async function bootstrap(): Promise<void> {
  const config = loadPurchasesConfig();
  const app = await createPurchasesApp(config);
  await app.listen(config.port, '0.0.0.0');
}

bootstrap().catch((error: unknown) => {
  process.stderr.write(`purchases failed to start: ${String(error)}\n`);
  process.exit(1);
});
