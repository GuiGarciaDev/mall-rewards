import { spawnSync } from 'node:child_process';
import path from 'node:path';

interface LintMessage {
  ruleId: string | null;
  severity: number;
}

interface LintResult {
  filePath: string;
  messages: LintMessage[];
}

const root = path.resolve(__dirname, '../..');
const fixtures = path.join(__dirname, '__fixtures__');

function lintFixtures(): Map<string, string[]> {
  const result = spawnSync(
    process.execPath,
    [
      path.join(root, 'node_modules/eslint/bin/eslint.js'),
      '--no-ignore',
      '--format',
      'json',
      fixtures,
    ],
    { cwd: root, encoding: 'utf8', maxBuffer: 50 * 1024 * 1024 },
  );
  const results = JSON.parse(result.stdout) as LintResult[];

  return new Map(
    results.map((file) => [
      path.relative(fixtures, file.filePath).split(path.sep).join('/'),
      file.messages
        .filter((message) => message.severity === 2)
        .map((message) => message.ruleId ?? 'fatal'),
    ]),
  );
}

describe('lint rules', () => {
  let errorsByFile: Map<string, string[]>;

  beforeAll(() => {
    errorsByFile = lintFixtures();
  });

  const errorsIn = (file: string): string[] => {
    const errors = errorsByFile.get(file);
    if (errors === undefined) {
      throw new Error(`${file} was not linted`);
    }
    return errors;
  };

  it('NFR-G06: forbids reading the system time in the domain layer', () => {
    expect(errorsIn('src/domain/reads-system-time.ts')).toEqual([
      'no-restricted-syntax',
      'no-restricted-syntax',
    ]);
  });

  it('NFR-G06: forbids generating ids directly in the application layer', () => {
    expect(errorsIn('src/application/generates-id.ts')).toContain('no-restricted-syntax');
  });

  it('NFR-G06: allows the infrastructure layer to read the system time', () => {
    expect(errorsIn('src/infra/repository.ts')).not.toContain('no-restricted-syntax');
  });

  it('NFR-G01: forbids framework imports in the domain layer', () => {
    expect(errorsIn('src/domain/imports-framework.ts')).toContain('no-restricted-imports');
  });

  it('NFR-G01: forbids the domain layer from importing outer layers', () => {
    expect(errorsIn('src/domain/imports-outer-layer.ts')).toContain('no-restricted-imports');
  });

  it('NFR-G01: accepts domain code that receives time through an injected clock', () => {
    expect(errorsIn('src/domain/uses-injected-clock.ts')).toEqual([]);
  });

  it.each([
    ['tests/focused.spec.ts', 'jest/no-focused-tests'],
    ['tests/skipped.spec.ts', 'jest/no-disabled-tests'],
    ['tests/without-assertion.spec.ts', 'jest/expect-expect'],
    ['tests/unawaited-async-assertion.spec.ts', 'jest/valid-expect'],
    ['tests/conditional-assertion.spec.ts', 'jest/no-conditional-expect'],
  ])('NFR-G26: rejects %s through %s', (file, rule) => {
    expect(errorsIn(file)).toContain(rule);
  });

  it('NFR-G26: accepts a test that awaits its assertion', () => {
    expect(errorsIn('tests/clean.spec.ts')).toEqual([]);
  });
});
