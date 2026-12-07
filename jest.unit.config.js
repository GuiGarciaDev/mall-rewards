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
    '!scripts/load.ts',
    '!scripts/rotate-identity-key.ts',
    '!scripts/requirements/check.ts',
    '!scripts/mutation/changed.ts',
    '!scripts/readme/{record,assets,screenshot}.ts',
    '!apps/fake-sefaz/src/generate-invoice-key.ts',
    '!apps/*/src/seed.ts',
    '!apps/*/src/migrate.ts',
    '!apps/*/src/revoke-all-sessions.ts',
    // Adapters are tested against real infrastructure by the integration tests.
    '!apps/*/src/infra/**',
    // The broker and outbox adapters of libs/messaging, run against RabbitMQ, Postgres and MongoDB.
    '!libs/messaging/src/{amqp-consumer,connection,mongo-outbox,postgres-outbox,publisher,runtime,topology}.ts',
  ],
  coverageReporters: ['text-summary', 'lcov'],
  coverageThreshold: {
    global: { branches: 80, functions: 80, lines: 80, statements: 80 },
    './apps/identity/src/domain/': { branches: 90, functions: 90, lines: 90, statements: 90 },
    './apps/identity/src/application/': { branches: 90, functions: 90, lines: 90, statements: 90 },
    './apps/gateway/src/domain/': { branches: 90, functions: 90, lines: 90, statements: 90 },
    './apps/gateway/src/application/': { branches: 90, functions: 90, lines: 90, statements: 90 },
    './apps/purchases/src/domain/': { branches: 90, functions: 90, lines: 90, statements: 90 },
    './apps/purchases/src/application/': { branches: 90, functions: 90, lines: 90, statements: 90 },
    './apps/wallet/src/domain/': { branches: 90, functions: 90, lines: 90, statements: 90 },
    './apps/wallet/src/application/': { branches: 90, functions: 90, lines: 90, statements: 90 },
    './apps/rewards/src/domain/': { branches: 90, functions: 90, lines: 90, statements: 90 },
    './apps/rewards/src/application/': { branches: 90, functions: 90, lines: 90, statements: 90 },
    './libs/contracts/src/': { branches: 90, functions: 90, lines: 90, statements: 90 },
    './apps/fake-sefaz/src/domain/': { branches: 90, functions: 90, lines: 90, statements: 90 },
  },
});
