import path from 'node:path';
import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers';

const REPOSITORY_ROOT = path.resolve(__dirname, '../../../..');
const IMAGE = 'mall-rewards/fake-sefaz:test';
const PORT = 3100;

export interface StartedFakeSefaz {
  container: StartedTestContainer;
  url: string;
}

/**
 * For the hook that starts fake-sefaz. Building its image after a change to a Dockerfile or a
 * library, while every other suite starts its own containers, takes longer than a test may.
 */
export const FAKE_SEFAZ_START_TIMEOUT_MS = 600_000;

let built: Promise<GenericContainer> | undefined;

/** Builds the fake-sefaz image from its Dockerfile once per test file and starts a container. */
export async function startFakeSefaz(
  environment: Record<string, string> = {},
): Promise<StartedFakeSefaz> {
  built ??= GenericContainer.fromDockerfile(REPOSITORY_ROOT, 'apps/fake-sefaz/Dockerfile')
    .withCache(true)
    .build(IMAGE, { deleteOnExit: false });
  await built;
  const container = await new GenericContainer(IMAGE)
    .withEnvironment({ LOG_LEVEL: 'warn', ...environment })
    .withExposedPorts(PORT)
    .withWaitStrategy(Wait.forHealthCheck())
    .start();
  return {
    container,
    url: `http://${container.getHost()}:${String(container.getMappedPort(PORT))}`,
  };
}
