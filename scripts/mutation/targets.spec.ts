import { mutationTargets } from './targets';

const patterns = [
  'libs/*/src/**/*.ts',
  'apps/*/src/domain/**/*.ts',
  'apps/gateway/src/infra/memory/**/*.ts',
  '!**/*.spec.ts',
  '!**/*.int-spec.ts',
  '!**/index.ts',
  '!libs/messaging/src/{connection,publisher}.ts',
];

describe('mutationTargets', () => {
  it('keeps the changed files that the mutate patterns include', () => {
    expect(
      mutationTargets(
        ['apps/wallet/src/domain/points.ts', 'libs/auth/src/guards.ts', 'docs/adr/0005.md'],
        patterns,
      ),
    ).toEqual(['apps/wallet/src/domain/points.ts', 'libs/auth/src/guards.ts']);
  });

  it('drops the changed files that no pattern includes', () => {
    expect(
      mutationTargets(
        ['apps/wallet/src/infra/memory/in-memory-ledger.ts', 'apps/wallet/src/main.ts'],
        patterns,
      ),
    ).toEqual([]);
  });

  it('drops the files that an exclusion pattern matches, braces included', () => {
    expect(
      mutationTargets(
        [
          'libs/messaging/src/connection.ts',
          'libs/messaging/src/publisher.ts',
          'libs/messaging/src/index.ts',
          'libs/messaging/src/consumer.ts',
        ],
        patterns,
      ),
    ).toEqual(['libs/messaging/src/consumer.ts']);
  });

  it('mutates the source file of a changed unit test', () => {
    expect(mutationTargets(['apps/wallet/src/domain/points.spec.ts'], patterns)).toEqual([
      'apps/wallet/src/domain/points.ts',
    ]);
  });

  it('mutates the source file of a changed integration test', () => {
    expect(mutationTargets(['libs/messaging/src/consumer.int-spec.ts'], patterns)).toEqual([
      'libs/messaging/src/consumer.ts',
    ]);
  });

  it('lists a file once when both it and its test changed', () => {
    expect(
      mutationTargets(
        ['apps/wallet/src/domain/points.spec.ts', 'apps/wallet/src/domain/points.ts'],
        patterns,
      ),
    ).toEqual(['apps/wallet/src/domain/points.ts']);
  });

  it('lists the files in path order, whatever order git gives them in', () => {
    expect(
      mutationTargets(['libs/auth/src/guards.ts', 'apps/wallet/src/domain/points.ts'], patterns),
    ).toEqual(['apps/wallet/src/domain/points.ts', 'libs/auth/src/guards.ts']);
  });

  it('accepts Windows separators', () => {
    expect(mutationTargets(['apps\\wallet\\src\\domain\\points.ts'], patterns)).toEqual([
      'apps/wallet/src/domain/points.ts',
    ]);
  });

  it('ignores files that are not TypeScript', () => {
    expect(
      mutationTargets(['libs/auth/src/guards.js', 'libs/auth/src/README.md'], patterns),
    ).toEqual([]);
  });
});
