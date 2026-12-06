const { createJestConfig } = require('./jest.preset');

module.exports = createJestConfig('int', {
  testTimeout: 180_000,
});
