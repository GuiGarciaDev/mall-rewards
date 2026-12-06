import path from 'node:path';

const testSuffix = /\.(spec|int-spec|e2e-spec)\.ts$/;

function sourceOf(file: string): string {
  return file.replace(testSuffix, '.ts');
}

// Read in order, as Stryker reads its `mutate` list: a pattern adds files, a `!` pattern removes them.
function isMutated(file: string, patterns: readonly string[]): boolean {
  return patterns.reduce(
    (mutated, pattern) =>
      pattern.startsWith('!')
        ? mutated && !path.posix.matchesGlob(file, pattern.slice(1))
        : mutated || path.posix.matchesGlob(file, pattern),
    false,
  );
}

export function mutationTargets(changed: readonly string[], patterns: readonly string[]): string[] {
  const targets = changed
    .map((file) => sourceOf(file.replaceAll('\\', '/')))
    .filter((file) => isMutated(file, patterns));
  return [...new Set(targets)].sort();
}
