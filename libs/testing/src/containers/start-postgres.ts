import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { IMAGES } from './images';

export type PostgresCustomizer = (container: PostgreSqlContainer) => PostgreSqlContainer;

export function startPostgres(
  customize: PostgresCustomizer = (container) => container,
): Promise<StartedPostgreSqlContainer> {
  return customize(new PostgreSqlContainer(IMAGES.postgres)).start();
}
