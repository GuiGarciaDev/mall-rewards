import { MongoDBContainer, type StartedMongoDBContainer } from '@testcontainers/mongodb';
import { IMAGES } from './images';

export interface StartedMongo {
  container: StartedMongoDBContainer;
  connectionString: string;
}

export async function startMongo(): Promise<StartedMongo> {
  const container = await new MongoDBContainer(IMAGES.mongo).start();
  const url = new URL(container.getConnectionString());
  url.searchParams.set('directConnection', 'true');
  return { container, connectionString: url.toString() };
}
