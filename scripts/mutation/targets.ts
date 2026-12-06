import path from 'node:path';

const testSuffix = /\.(spec|int-spec|e2e-spec)\.ts$/;

function sourceOf(file: string): string {
  return file.replace(testSuffix, '.ts');
}

export function mutationTargets(changed: readonly string[], patterns: readonly string[]): string[] {
  const includes = patterns.filter((pattern) => !pattern.startsWith('!'));
  const excludes = patterns
    .filter((pattern) => pattern.startsWith('!'))
    .map((pattern) => pattern.slice(1));
  const matchesAny = (file: string, globs: readonly string[]): boolean =>
    globs.some((glob) => path.posix.matchesGlob(file, glob));

  const targets = changed
    .map((file) => sourceOf(file.replaceAll('\\', '/')))
    .filter((file) => file.endsWith('.ts'))
    .filter((file) => matchesAny(file, includes) && !matchesAny(file, excludes));
  return [...new Set(targets)].sort();
}
