import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { missingVariables } from './env-sync';

const root = path.resolve(__dirname, '..');
const envFile = path.join(root, '.env');
const exampleFile = path.join(root, '.env.example');
const identityKeyFile = path.join(root, 'keys/identity/jwt-private.pem');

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
  if (existsSync(identityKeyFile)) {
    return;
  }
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 3072,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  mkdirSync(path.dirname(identityKeyFile), { recursive: true });
  writeFileSync(identityKeyFile, privateKey, { mode: 0o600 });
  process.stdout.write(`generated the identity JWT signing key at ${identityKeyFile}\n`);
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
run('start the infrastructure with docker', 'docker', ['compose', 'up', '--detach', '--wait']);
// npm sets npm_execpath; running its CLI through node avoids spawning npm.cmd through a shell.
const npm = process.env['npm_execpath'];
if (npm === undefined) {
  process.stderr.write('run this script through npm: npm run setup\n');
  process.exit(1);
}
run('apply the identity migrations', process.execPath, [npm, 'run', 'identity:migrate']);
run('seed the identity admin', process.execPath, [npm, 'run', 'identity:seed']);

process.stdout.write('infrastructure is up and healthy\n');
