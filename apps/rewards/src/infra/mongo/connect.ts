import { createConnection } from 'mongoose';
import { registerModels, type RewardsModels } from './models';

const SERVER_SELECTION_TIMEOUT_MS = 5_000;

/** The indexes and collections come from the migration job (NFR-G30), never from the service. */
export async function connectMongo(url: string): Promise<RewardsModels> {
  const connection = createConnection(url, {
    autoIndex: false,
    autoCreate: false,
    serverSelectionTimeoutMS: SERVER_SELECTION_TIMEOUT_MS,
  });
  await connection.asPromise();
  return registerModels(connection);
}
