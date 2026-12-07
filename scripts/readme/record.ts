import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const [output, title, ...command] = process.argv.slice(2);

if (!output || !title || command.length === 0) {
  process.stderr.write('Usage: npm run readme:record -- <output.cast> <title> <command...>\n');
  process.exit(2);
}

const started = process.hrtime.bigint();
const elapsed = (): number => Number(process.hrtime.bigint() - started) / 1e9;
const events: [number, 'o', string][] = [];

// Jest and Stryker only colour their output on a TTY unless asked to.
const child = spawn(command.join(' '), {
  shell: true,
  env: { ...process.env, FORCE_COLOR: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});

const capture = (chunk: Buffer): void => {
  const text = chunk.toString('utf8');
  events.push([elapsed(), 'o', text]);
  process.stdout.write(text);
};

child.stdout.on('data', capture);
child.stderr.on('data', capture);

child.on('close', (code) => {
  const header = { version: 2, width: 100, height: 26, title, command: command.join(' ') };
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, [header, ...events].map((line) => JSON.stringify(line)).join('\n') + '\n');
  process.exit(code ?? 1);
});
