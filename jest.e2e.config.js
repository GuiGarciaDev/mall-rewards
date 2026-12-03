const { createJestConfig } = require('./jest.preset');

module.exports = createJestConfig('e2e', {
  testTimeout: 120_000,
  maxWorkers: 1,
  setupFiles: ['<rootDir>/infra/trust-edge-ca.ts'],
});
