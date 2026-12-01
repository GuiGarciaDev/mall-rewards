import { spawnSync } from 'node:child_process';
import path from 'node:path';

const root = path.resolve(__dirname, '../..');
const cli = path.join(root, 'node_modules/@commitlint/cli/cli.js');

function lintCommitMessage(message: string): { status: number | null; output: string } {
  const result = spawnSync(process.execPath, [cli], {
    cwd: root,
    input: message,
    encoding: 'utf8',
  });
  return { status: result.status, output: result.stdout + result.stderr };
}

describe('commit message convention', () => {
  it.each([
    'feat(purchases): accept invoice access keys',
    'fix: reject expired refresh tokens',
    'chore(deps): bump jest',
  ])('NFR-G26: accepts the conventional commit "%s"', (message) => {
    expect(lintCommitMessage(message)).toEqual({ status: 0, output: '' });
  });

  it.each([
    ['without a type', 'added invoice validation', /type-empty/],
    ['with an unknown type', 'feature: add invoice validation', /type-enum/],
    ['without a subject', 'feat:', /subject-empty/],
  ])('NFR-G26: rejects a message %s', (_case, message, rule) => {
    const result = lintCommitMessage(message);

    expect(result.status).not.toBe(0);
    expect(result.output).toMatch(rule);
  });
});
