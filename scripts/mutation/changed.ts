import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { mutationTargets } from './targets';

const root = path.resolve(__dirname, '../..');
const base = process.argv[2] ?? 'origin/develop';

const changed = execFileSync('git', ['diff', '--name-only', '--diff-filter=d', `${base}...HEAD`], {
  cwd: root,
  encoding: 'utf8',
})
  .split('\n')
  .filter(Boolean);

const config = JSON.parse(readFileSync(path.join(root, 'stryker.config.json'), 'utf8')) as {
  mutate: string[];
};
const targets = mutationTargets(changed, config.mutate).filter((file) =>
  existsSync(path.join(root, file)),
);

if (targets.length === 0) {
  process.stdout.write(`no mutable file changed since ${base}\n`);
  process.exit(0);
}

process.stdout.write(`mutating ${String(targets.length)} file(s) changed since ${base}\n`);
const stryker = path.join(root, 'node_modules/@stryker-mutator/core/bin/stryker.js');
const run = spawnSync(
  process.execPath,
  [stryker, 'run', '--ignoreStatic', '--mutate', targets.join(','), ...process.argv.slice(3)],
  { cwd: root, stdio: 'inherit' },
);
process.exit(run.status ?? 1);
