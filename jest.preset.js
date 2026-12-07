const suffixes = { unit: 'spec', int: 'int-spec', e2e: 'e2e-spec' };

const swcTransform = [
  '@swc/jest',
  {
    jsc: {
      target: 'es2023',
      parser: { syntax: 'typescript', decorators: true },
      transform: { legacyDecorator: true, decoratorMetadata: true },
    },
  },
];

function createJestConfig(kind, overrides = {}) {
  const suffix = suffixes[kind];
  if (!suffix) {
    throw new Error(`Unknown test kind: ${kind}`);
  }

  return {
    displayName: kind,
    rootDir: __dirname,
    testEnvironment: 'node',
    testMatch: [`**/*.${suffix}.ts`],
    testPathIgnorePatterns: ['/node_modules/', '/dist/', '/__fixtures__/', '<rootDir>/.claude/'],
    modulePathIgnorePatterns: [
      '<rootDir>/.stryker-tmp/',
      '<rootDir>/reports/',
      '<rootDir>/.claude/',
      '/dist/',
    ],
    moduleFileExtensions: ['ts', 'js', 'json'],
    transform: { '^.+\\.ts$': swcTransform },
    moduleNameMapper: {
      '^@mall/([^/]+)$': '<rootDir>/libs/$1/src',
      // Generated code (the Prisma client) imports its siblings with the .js extension of the build.
      '^(\\.{1,2}/.*)\\.js$': '$1',
    },
    randomize: true,
    errorOnDeprecated: true,
    clearMocks: true,
    restoreMocks: true,
    ...overrides,
  };
}

module.exports = { createJestConfig };
