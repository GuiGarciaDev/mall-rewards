import { eventually } from '@mall/testing';
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';

const root = path.resolve(__dirname, '..');
const NETWORK = 'mall-rewards_backend';
const SLOW_UPSTREAM = 'mall-rewards-slow-upstream';
const GATEWAY = 'mall-rewards-shutdown-gateway';
const UPSTREAM_DELAY_MS = 3_000;

function docker(...args: string[]): string {
  const result = spawnSync('docker', args, { cwd: root, encoding: 'utf8', timeout: 60_000 });
  if (result.status !== 0) {
    throw new Error(`docker ${args.join(' ')} failed:\n${result.stderr}`);
  }
  return result.stdout.trim();
}

function removeContainers(): void {
  spawnSync('docker', ['rm', '--force', SLOW_UPSTREAM, GATEWAY], { cwd: root });
}

/** Answers every request after a delay, and says when one arrives. */
const slowServer = `require('node:http').createServer((request, response) => {
  console.log('received ' + request.url);
  setTimeout(() => {
    response.setHeader('content-type', 'application/json');
    response.end('{"slow":true}');
  }, ${String(UPSTREAM_DELAY_MS)});
}).listen(8080);`;

/** Calls the gateway from inside the backend network and prints the status and body it got. */
function callGateway(): Promise<string> {
  const script = `fetch('http://${GATEWAY}:3000/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  }).then(async (response) => console.log(response.status, await response.text()),
    (error) => console.log('failed', error.cause?.code ?? error.message));`;
  return new Promise((resolve) => {
    const client = spawn(
      'docker',
      ['run', '--rm', '--network', NETWORK, 'node:26-alpine', 'node', '-e', script],
      { cwd: root },
    );
    let output = '';
    client.stdout.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')));
    client.on('close', () => {
      resolve(output.trim());
    });
  });
}

describe('graceful shutdown of a service container', () => {
  beforeAll(async () => {
    removeContainers();
    docker(
      'run',
      '--detach',
      '--name',
      SLOW_UPSTREAM,
      '--network',
      NETWORK,
      'node:26-alpine',
      'node',
      '-e',
      slowServer,
    );
    // The gateway image as compose runs it, with identity replaced by the slow server.
    docker(
      'compose',
      'run',
      '--detach',
      '--no-deps',
      '--name',
      GATEWAY,
      '--env',
      `IDENTITY_URL=http://${SLOW_UPSTREAM}:8080`,
      'gateway',
    );
    await eventually(
      () => {
        const status = docker('inspect', '--format', '{{.State.Health.Status}}', GATEWAY);
        if (status !== 'healthy') {
          throw new Error(`the gateway is ${status}`);
        }
      },
      { timeoutMs: 60_000, intervalMs: 1_000 },
    );
  });

  afterAll(() => {
    removeContainers();
  });

  it('NFR-G19: on SIGTERM a request in flight completes and the process exits 0 in under 10 s', async () => {
    const answer = callGateway();
    await eventually(
      () => {
        expect(docker('logs', SLOW_UPSTREAM)).toContain('received /auth/login');
      },
      { timeoutMs: 30_000, intervalMs: 100 },
    );

    const signalled = Date.now();
    docker('kill', '--signal', 'SIGTERM', GATEWAY);
    docker('wait', GATEWAY);
    const exitedAfterMs = Date.now() - signalled;

    expect(await answer).toBe('200 {"slow":true}');
    expect(docker('inspect', '--format', '{{.State.ExitCode}}', GATEWAY)).toBe('0');
    expect(exitedAfterMs).toBeLessThan(10_000);
    expect(exitedAfterMs).toBeGreaterThan(UPSTREAM_DELAY_MS / 2);
  });
});
