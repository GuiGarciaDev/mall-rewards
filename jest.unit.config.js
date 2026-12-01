const { createJestConfig } = require('./jest.preset');

module.exports = createJestConfig('unit', {
  collectCoverageFrom: [
    'apps/*/src/**/*.ts',
    'libs/*/src/**/*.ts',
    'scripts/**/*.ts',
    '!**/*.spec.ts',
    '!**/*.int-spec.ts',
    '!**/*.e2e-spec.ts',
    '!**/index.ts',
    '!**/main.ts',
    // Covered by integration tests: they only make sense against real containers or processes.
    '!libs/testing/src/containers/start-*.ts',
    '!scripts/setup.ts',
    '!scripts/requirements/check.ts',
  ],
  coverageReporters: ['text-summary', 'lcov'],
  coverageThreshold: {
    global: { branches: 80, functions: 80, lines: 80, statements: 80 },
  },
});
