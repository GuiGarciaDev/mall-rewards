import { z } from 'zod';
import { connectMongo } from './infra/mongo/connect';
import { migrate } from './infra/mongo/models';

/** The one-off job that creates the collections, the validator and the indexes (NFR-G30). */
async function run(): Promise<void> {
  const url = z.url({ protocol: /^mongodb(\+srv)?$/ }).parse(process.env['REWARDS_MONGO_URL']);
  const models = await connectMongo(url);
  try {
    await migrate(models);
  } finally {
    await models.connection.close();
  }
  process.stdout.write('rewards collections and indexes are up to date\n');
}

run().catch((error: unknown) => {
  process.stderr.write(`rewards migration failed: ${String(error)}\n`);
  process.exit(1);
});
