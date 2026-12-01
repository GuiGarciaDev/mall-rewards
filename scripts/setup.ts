import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '..');
const envFile = path.join(root, '.env');

if (!existsSync(envFile)) {
  copyFileSync(path.join(root, '.env.example'), envFile);
  process.stdout.write('created .env from .env.example\n');
}

const compose = spawnSync('docker', ['compose', 'up', '--detach', '--wait'], {
  cwd: root,
  stdio: 'inherit',
});

if (compose.error) {
  process.stderr.write(`could not run docker: ${compose.error.message}\n`);
  process.exit(1);
}
if (compose.status !== 0) {
  process.exit(compose.status ?? 1);
}

process.stdout.write('infrastructure is up and healthy\n');
