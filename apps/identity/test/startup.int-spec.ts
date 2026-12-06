import { spawnSync } from 'node:child_process';
import path from 'node:path';

const root = path.resolve(__dirname, '../../..');

describe('identity startup', () => {
  it('NFR-G14: refuses to start without its configuration and names what is missing', () => {
    const result = spawnSync(
      process.execPath,
      [path.join(root, 'node_modules/tsx/dist/cli.mjs'), 'apps/identity/src/main.ts'],
      {
        cwd: root,
        encoding: 'utf8',
        env: { PATH: process.env['PATH'], SystemRoot: process.env['SystemRoot'] },
        timeout: 60_000,
      },
    );

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('identity failed to start');
    expect(result.stderr).toMatch(/IDENTITY_DATABASE_URL: /);
    expect(result.stderr).toMatch(/IDENTITY_REDIS_URL: /);
    expect(result.stderr).toMatch(/IDENTITY_JWT_PRIVATE_KEY: /);
  });
});
