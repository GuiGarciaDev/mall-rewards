import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { missingVariables } from './env-sync';

const root = path.resolve(__dirname, '..');
const envFile = path.join(root, '.env');
const exampleFile = path.join(root, '.env.example');
// Phase 1 kept the key in a file; reusing it keeps already issued tokens valid.
const legacyIdentityKeyFile = path.join(root, 'keys/identity/jwt-private.pem');
const identityKeyVariable = 'IDENTITY_JWT_PRIVATE_KEY';
const INFRASTRUCTURE_SERVICES = [
  'postgres',
  'mongo',
  'redis-identity',
  'redis-gateway',
  'rabbitmq',
];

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

function generateIdentityKey(): void {
  const current = readFileSync(envFile, 'utf8');
  if (parseEnv(current)[identityKeyVariable]) {
    return;
  }
  const privateKey = existsSync(legacyIdentityKeyFile)
    ? readFileSync(legacyIdentityKeyFile, 'utf8')
    : generateKeyPairSync('rsa', {
        modulusLength: 3072,
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
        publicKeyEncoding: { type: 'spki', format: 'pem' },
      }).privateKey;
  const encoded = Buffer.from(privateKey).toString('base64');
  writeFileSync(envFile, `${current.trimEnd()}\n\n${identityKeyVariable}=${encoded}\n`);
  process.stdout.write(`stored the identity JWT signing key in .env (${identityKeyVariable})\n`);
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
generateIdentityKey();
run('start the infrastructure with docker', 'docker', [
  'compose',
  'up',
  '--detach',
  '--wait',
  ...INFRASTRUCTURE_SERVICES,
]);
// npm sets npm_execpath; running its CLI through node avoids spawning npm.cmd through a shell.
const npm = process.env['npm_execpath'];
if (npm === undefined) {
  process.stderr.write('run this script through npm: npm run setup\n');
  process.exit(1);
}
run('apply the identity migrations', process.execPath, [npm, 'run', 'identity:migrate']);
run('seed the identity admin', process.execPath, [npm, 'run', 'identity:seed']);
run('build and start the services with docker', 'docker', [
  'compose',
  'up',
  '--detach',
  '--wait',
  '--build',
  'identity',
  'gateway',
]);

const gatewayPort = parseEnv(readFileSync(envFile, 'utf8'))['GATEWAY_PUBLISHED_PORT'];
process.stdout.write(
  `infrastructure and services are up; gateway at http://127.0.0.1:${String(gatewayPort)}\n`,
);
