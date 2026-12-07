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

let built: Promise<string> | undefined;

/**
 * CI builds the image once before Jest starts and names it in FAKE_SEFAZ_IMAGE: one build per test
 * file, run by parallel workers next to every other suite's containers, failed there now and then.
 */
function fakeSefazImage(): Promise<string> {
  const prebuilt = process.env.FAKE_SEFAZ_IMAGE;
  if (prebuilt) return Promise.resolve(prebuilt);
  built ??= GenericContainer.fromDockerfile(REPOSITORY_ROOT, 'apps/fake-sefaz/Dockerfile')
    .withCache(true)
    .build(IMAGE, { deleteOnExit: false })
    .then(() => IMAGE);
  return built;
}

/** Starts a fake-sefaz container, building its image first unless CI already built it. */
export async function startFakeSefaz(
  environment: Record<string, string> = {},
): Promise<StartedFakeSefaz> {
  const container = await new GenericContainer(await fakeSefazImage())
    .withEnvironment({ LOG_LEVEL: 'warn', ...environment })
    .withExposedPorts(PORT)
    .withWaitStrategy(Wait.forHealthCheck())
    .start();
  return {
    container,
    url: `http://${container.getHost()}:${String(container.getMappedPort(PORT))}`,
  };
}
