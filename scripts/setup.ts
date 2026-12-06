import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { missingVariables, withValues } from './env-sync';

const root = path.resolve(__dirname, '..');
const envFile = path.join(root, '.env');
const exampleFile = path.join(root, '.env.example');
// Phase 1 kept the key in a file; reusing it keeps already issued tokens valid.
const legacyIdentityKeyFile = path.join(root, 'keys/identity/jwt-private.pem');
const identityKeyVariable = 'IDENTITY_JWT_PRIVATE_KEY';
// Published ahead of use, so the first rotation already finds it in every verifier's cache.
const nextIdentityKeyVariable = 'IDENTITY_JWT_NEXT_PRIVATE_KEY';
const STACK = [
  'postgres',
  'mongo',
  'redis-identity',
  'redis-gateway',
  'redis-wallet',
  'redis-rewards',
  'rabbitmq',
  'fake-sefaz',
  'identity',
  'purchases',
  'wallet',
  'rewards',
  'gateway',
  'jaeger',
  'prometheus',
  'grafana',
  'edge',
];
const edgeCertificatesDirectory = path.join(root, 'keys/edge');

function syncEnvFile(): void {
  const example = readFileSync(exampleFile, 'utf8');
  if (!existsSync(envFile)) {
    writeFileSync(envFile, example);
    process.stdout.write('created .env from .env.example\n');
    return;
  }
  const missing = missingVariables(readFileSync(envFile, 'utf8'), example);
  if (missing.length > 0) {
    writeFileSync(envFile, `${readFileSync(envFile, 'utf8').trimEnd()}\n\n${missing.join('\n')}\n`);
    process.stdout.write(
      `added to .env: ${missing.map((line) => line.split('=')[0]).join(', ')}\n`,
    );
  }
}

function newRsaKey(): string {
  return generateKeyPairSync('rsa', {
    modulusLength: 3072,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  }).privateKey;
}

function storeKeyIfMissing(variable: string, privateKey: () => string): void {
  const current = readFileSync(envFile, 'utf8');
  if (parseEnv(current)[variable]) {
    return;
  }
  const encoded = Buffer.from(privateKey()).toString('base64');
  writeFileSync(envFile, withValues(current, { [variable]: encoded }));
  process.stdout.write(`stored an identity JWT signing key in .env (${variable})\n`);
}

function generateIdentityKeys(): void {
  storeKeyIfMissing(identityKeyVariable, () =>
    existsSync(legacyIdentityKeyFile) ? readFileSync(legacyIdentityKeyFile, 'utf8') : newRsaKey(),
  );
  storeKeyIfMissing(nextIdentityKeyVariable, newRsaKey);
}

/** Creates the local CA and the edge proxy's certificate once; they are reused afterwards. */
function generateEdgeCertificates(): void {
  if (existsSync(path.join(edgeCertificatesDirectory, 'server.crt'))) {
    return;
  }
  mkdirSync(edgeCertificatesDirectory, { recursive: true });
  // The container runs as root to install openssl; the files go back to the host user.
  const owner =
    process.getuid === undefined || process.getgid === undefined
      ? []
      : ['--env', `OWNER=${String(process.getuid())}:${String(process.getgid())}`];
  run('generate the edge certificates with docker', 'docker', [
    'run',
    '--rm',
    ...owner,
    '--volume',
    `${edgeCertificatesDirectory}:/out`,
    '--volume',
    `${path.join(root, 'infra/edge/generate-certificates.sh')}:/generate-certificates.sh:ro`,
    'alpine:3',
    'sh',
    '/generate-certificates.sh',
  ]);
  process.stdout.write('generated the local CA and the edge certificate in keys/edge\n');
}

function run(description: string, command: string, args: string[]): void {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit' });
  if (result.error) {
    process.stderr.write(`could not ${description}: ${result.error.message}\n`);
    process.exit(1);
  }
  if (result.status !== 0) {
    process.stderr.write(`failed to ${description}\n`);
    process.exit(result.status ?? 1);
  }
}

syncEnvFile();
generateIdentityKeys();
generateEdgeCertificates();
// Compose starts the infrastructure, runs the migration and seed jobs, then the services, each
// waiting for what it depends on; nothing reaches the databases from the host.
run('build and start the stack with docker', 'docker', [
  'compose',
  'up',
  '--detach',
  '--wait',
  '--build',
  '--remove-orphans',
  ...STACK,
]);

const edgePort = parseEnv(readFileSync(envFile, 'utf8'))['EDGE_HTTPS_PUBLISHED_PORT'];
const grafanaPort = parseEnv(readFileSync(envFile, 'utf8'))['EDGE_GRAFANA_PUBLISHED_PORT'];
process.stdout.write(
  `the stack is up at https://127.0.0.1:${String(edgePort)} (trust keys/edge/ca.crt, e.g. curl --cacert keys/edge/ca.crt)\n`,
);
process.stdout.write(
  `Grafana, with the dashboards and the traces, is at https://127.0.0.1:${String(grafanaPort)}\n`,
);
