import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { checkRequirements, extractKnownIds, type SourceFile } from './requirements';

const root = path.resolve(__dirname, '../..');
const testRoots = ['apps', 'libs', 'scripts', 'tooling', 'infra'];
const skippedDirectories = new Set(['node_modules', 'dist', 'coverage', '__fixtures__']);
const testFile = /\.(spec|int-spec|e2e-spec)\.ts$/;

function walk(directory: string): string[] {
  if (!existsSync(directory)) {
    return [];
  }
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      return skippedDirectories.has(entry.name) ? [] : walk(fullPath);
    }
    return [fullPath];
  });
}

function read(filePath: string): SourceFile {
  return { path: path.relative(root, filePath), content: readFileSync(filePath, 'utf8') };
}

const phasesDirectory = path.join(root, 'docs/phases');
const phases = existsSync(phasesDirectory)
  ? readdirSync(phasesDirectory)
      .map((phase) => path.join(phasesDirectory, phase, 'README.md'))
      .filter((readme) => existsSync(readme))
      .map(read)
  : [];

const tests = testRoots
  .flatMap((directory) => walk(path.join(root, directory)))
  .filter((file) => testFile.test(file))
  .map(read);

const knownIds = extractKnownIds(readFileSync(path.join(root, 'docs/requirements.md'), 'utf8'));
const result = checkRequirements({ knownIds, phases, tests });

for (const { id, phase } of result.missing) {
  process.stderr.write(`missing test: ${id} (declared in ${phase})\n`);
}
for (const { id, phase } of result.unknown) {
  process.stderr.write(`unknown requirement: ${id} (declared in ${phase})\n`);
}

if (!result.ok) {
  process.exit(1);
}
process.stdout.write(
  `requirements check passed: ${String(phases.length)} phase(s), ${String(tests.length)} test file(s)\n`,
);
