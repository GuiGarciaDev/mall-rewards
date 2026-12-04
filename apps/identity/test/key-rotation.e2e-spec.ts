import { outsideRateLimit } from '@mall/testing';
import { decodeProtectedHeader } from 'jose';
import { spawnSync } from 'node:child_process';
import { randomInt, randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { publicJwkOf } from '../src/infra/jwt/key-set';
import { generateCpf } from './support';

const root = path.resolve(__dirname, '../../..');
const envFile = path.join(root, '.env');
const env = parseEnv(readFileSync(envFile, 'utf8'));
const KEY_VARIABLES = [
  'IDENTITY_JWT_PRIVATE_KEY',
  'IDENTITY_JWT_NEXT_PRIVATE_KEY',
  'IDENTITY_JWT_RETIRED_PUBLIC_KEYS',
] as const;

const api = `https://127.0.0.1:${String(env['EDGE_HTTPS_PUBLISHED_PORT'])}/api`;

function run(command: string, args: string[], environment: NodeJS.ProcessEnv = process.env) {
  const result = spawnSync(command, args, {
    cwd: root,
    encoding: 'utf8',
    env: environment,
    timeout: 120_000,
    shell: process.platform === 'win32',
  });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed:\n${result.stdout}\n${result.stderr}`);
  }
}

/** Recreates the identity container; without overrides, with the keys of .env again. */
function restartIdentity(keys: Partial<Record<(typeof KEY_VARIABLES)[number], string>> = {}) {
  const environment = { ...process.env, ...keys };
  run('docker', ['compose', 'up', '--detach', '--wait', 'identity'], environment);
}

async function registerCustomer(): Promise<string> {
  const email = `rotation-${randomUUID()}@example.com`;
  await fetch(`${api}/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'Rotation Customer',
      email,
      cpf: generateCpf(randomInt(1, 899_999_999)),
      password: 'e2e-password-1',
    }),
  });
  return email;
}

async function tokensOf(email: string): Promise<{ accessToken: string; refreshToken: string }> {
  const response = await outsideRateLimit(() =>
    fetch(`${api}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: 'e2e-password-1' }),
    }),
  );
  return (await response.json()) as { accessToken: string; refreshToken: string };
}

async function signIn(email: string): Promise<string> {
  return (await tokensOf(email)).accessToken;
}

async function refreshStatus(refreshToken: string): Promise<number> {
  const response = await fetch(`${api}/auth/refresh`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ refreshToken }),
  });
  return response.status;
}

async function meStatus(accessToken: string): Promise<number> {
  return (await fetch(`${api}/auth/me`, { headers: { authorization: `Bearer ${accessToken}` } }))
    .status;
}

const decodePem = (base64: string | undefined) =>
  Buffer.from(String(base64), 'base64').toString('utf8');

describe('signing key rotation on the running stack', () => {
  let workspace: string;

  beforeAll(() => {
    workspace = mkdtempSync(path.join(tmpdir(), 'key-rotation-'));
  });

  afterAll(() => {
    restartIdentity();
    rmSync(workspace, { recursive: true, force: true });
  });

  it('NFR-ID06: rotate the key, restart identity, and both the old and the new token work through the gateway', async () => {
    const email = await registerCustomer();
    const before = await signIn(email);
    // A copy, so the test rotates with the real script without touching the developer's .env.
    const rotatedEnvFile = path.join(workspace, '.env');
    copyFileSync(envFile, rotatedEnvFile);
    run('npm', ['run', '-s', 'identity:rotate-key', '--', '--env-file', rotatedEnvFile]);
    const rotated = parseEnv(readFileSync(rotatedEnvFile, 'utf8'));

    restartIdentity(Object.fromEntries(KEY_VARIABLES.map((name) => [name, rotated[name]])));
    const after = await signIn(email);

    expect(decodeProtectedHeader(before).kid).toBe(
      publicJwkOf(decodePem(env['IDENTITY_JWT_PRIVATE_KEY'])).kid,
    );
    expect(decodeProtectedHeader(after).kid).toBe(
      publicJwkOf(decodePem(env['IDENTITY_JWT_NEXT_PRIVATE_KEY'])).kid,
    );
    expect(await meStatus(before)).toBe(200);
    expect(await meStatus(after)).toBe(200);
  });

  it('NFR-ID06: the compromise runbook command ends every session, so no refresh token works', async () => {
    const first = await tokensOf(await registerCustomer());
    const second = await tokensOf(await registerCustomer());

    run('docker', [
      'compose',
      'exec',
      '-T',
      'identity',
      'node',
      'apps/identity/dist/revoke-all-sessions.js',
    ]);

    expect(await refreshStatus(first.refreshToken)).toBe(401);
    expect(await refreshStatus(second.refreshToken)).toBe(401);
  });
});
