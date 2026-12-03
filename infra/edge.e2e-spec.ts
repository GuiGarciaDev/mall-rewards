import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { connect, rootCertificates } from 'node:tls';
import path from 'node:path';
import { parseEnv } from 'node:util';

const root = path.resolve(__dirname, '..');
const env = parseEnv(readFileSync(path.join(root, '.env'), 'utf8'));

function required(name: string): string {
  const value = env[name];
  if (value === undefined) {
    throw new Error(`${name} is missing from .env; run npm run setup`);
  }
  return value;
}

const httpsPort = Number(required('EDGE_HTTPS_PUBLISHED_PORT'));
const edge = `https://127.0.0.1:${String(httpsPort)}`;
const plainEdge = `http://127.0.0.1:${required('EDGE_HTTP_PUBLISHED_PORT')}`;

function docker(...args: string[]): string {
  const result = spawnSync('docker', args, { cwd: root, encoding: 'utf8', timeout: 60_000 });
  if (result.status !== 0) {
    throw new Error(`docker ${args.join(' ')} failed:\n${result.stderr}`);
  }
  return result.stdout.trim();
}

function gatewayRedis(...args: string[]): string {
  return docker(
    'compose',
    'exec',
    '-T',
    '-e',
    `REDISCLI_AUTH=${required('GATEWAY_REDIS_PASSWORD')}`,
    'redis-gateway',
    'redis-cli',
    '--no-auth-warning',
    ...args,
  );
}

function rateLimitKeys(): string[] {
  return gatewayRedis('--scan', '--pattern', 'gateway:rate-limit:ip:*')
    .split('\n')
    .filter((key) => key !== '');
}

/** Opens a TLS connection trusting only the public roots, without the local CA. */
function handshakeWithPublicRootsOnly(): Promise<string> {
  return new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port: httpsPort, ca: [...rootCertificates] });
    socket.once('secureConnect', () => {
      socket.destroy();
      resolve('trusted');
    });
    socket.once('error', (error: NodeJS.ErrnoException) => {
      resolve(error.code ?? error.message);
    });
  });
}

describe('the edge proxy', () => {
  beforeEach(() => {
    gatewayRedis('FLUSHALL');
  });

  afterAll(() => {
    gatewayRedis('FLUSHALL');
  });

  it('NFR-G28: serves HTTPS with a certificate the local CA vouches for, and that no public root does', async () => {
    const response = await fetch(`${edge}/health/live`);

    expect(response.status).toBe(200);
    expect(await handshakeWithPublicRootsOnly()).toMatch(
      /UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT/,
    );
  });

  it('NFR-G28: sends a single HSTS header, set by the edge, on gateway answers', async () => {
    const response = await fetch(`${edge}/api/auth/me`);

    expect(response.status).toBe(401);
    expect(response.headers.get('strict-transport-security')).toBe('max-age=31536000');
  });

  it('NFR-G28: plain HTTP only redirects to the same path over HTTPS', async () => {
    const response = await fetch(`${plainEdge}/api/auth/me?full=1`, { redirect: 'manual' });

    expect(response.status).toBe(308);
    expect(response.headers.get('location')).toBe(`${edge}/api/auth/me?full=1`);
  });

  it('NFR-GW06: the gateway counts the client the edge saw, not an address the client wrote', async () => {
    const edgeAddress = docker(
      'inspect',
      '--format',
      '{{(index .NetworkSettings.Networks "mall-rewards_edge").IPAddress}}',
      docker('compose', 'ps', '--quiet', 'edge'),
    );

    const response = await fetch(`${edge}/.well-known/jwks.json`, {
      headers: { 'x-forwarded-for': '6.6.6.6' },
    });
    const keys = rateLimitKeys();

    expect(response.status).toBe(200);
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatch(/^gateway:rate-limit:ip:[0-9a-f.:]+$/);
    expect(keys[0]).not.toContain('6.6.6.6');
    expect(keys[0]).not.toBe(`gateway:rate-limit:ip:${edgeAddress}`);
  });

  it('NFR-GW09: a burst above the edge rate gets 429 from Nginx before it reaches the gateway', async () => {
    const sent = 120;

    const responses = await Promise.all(
      Array.from({ length: sent }, () => fetch(`${edge}/.well-known/jwks.json`)),
    );
    const statuses = responses.map((response) => response.status);
    const rejected = responses.find((response) => response.status === 429);
    const [key = ''] = rateLimitKeys();
    const counted = Number(gatewayRedis('GET', key));

    expect(new Set(statuses)).toEqual(new Set([200, 429]));
    expect(counted).toBe(statuses.filter((code) => code === 200).length);
    expect(counted).toBeLessThan(sent);
    expect(rejected?.headers.get('content-type')).toMatch(/^application\/problem\+json/);
    expect(rejected?.headers.get('strict-transport-security')).toBe('max-age=31536000');
    expect(await rejected?.json()).toMatchObject({ status: 429, title: 'Too Many Requests' });
  });
});
