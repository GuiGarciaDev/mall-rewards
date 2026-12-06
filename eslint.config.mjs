import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import prettier from 'eslint-config-prettier';
import { importX } from 'eslint-plugin-import-x';
import jest from 'eslint-plugin-jest';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const frameworkAndInfrastructurePackages = [
  '@nestjs/*',
  '@prisma/*',
  'mongoose',
  'mongodb',
  'amqplib',
  'ioredis',
  'pg',
  'express',
  'class-validator',
  'class-transformer',
  '@opentelemetry/*',
  'prom-client',
];

const coreLayerMessage =
  'Domain and application layers must not depend on frameworks or infrastructure.';

export default defineConfig(
  globalIgnores([
    '**/node_modules/',
    '**/dist/',
    '**/coverage/',
    'reports/',
    '.stryker-tmp/',
    '**/__fixtures__/',
    '**/infra/prisma/generated/',
  ]),
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      globals: globals.node,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: { 'import-x': importX },
    rules: {
      'no-console': 'error',
      '@typescript-eslint/consistent-type-imports': 'error',
      'import-x/no-extraneous-dependencies': 'error',
      'import-x/no-relative-packages': 'error',
      // Nest modules are empty classes carrying a decorator.
      '@typescript-eslint/no-extraneous-class': ['error', { allowWithDecorator: true }],
      // Nest types its option bags as classes, so every object literal passed to it is flagged.
      '@typescript-eslint/no-unsafe-class-instance-assignment': 'off',
    },
  },
  {
    files: ['**/*.{js,cjs,mjs}'],
    extends: [tseslint.configs.disableTypeChecked],
    rules: {
      '@typescript-eslint/no-require-imports': 'off',
    },
  },
  {
    // k6 scripts run in k6's own runtime, not in Node.
    files: ['load/**/*.js'],
    languageOptions: { globals: { __ENV: 'readonly', __VU: 'readonly', __ITER: 'readonly' } },
  },
  {
    // These scripts write SVG markup, where coordinates are numbers by nature.
    files: ['scripts/readme/**/*.ts'],
    rules: {
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
    },
  },
  {
    files: ['**/src/domain/**/*.ts', '**/src/application/**/*.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "NewExpression[callee.name='Date'][arguments.length=0]",
          message: 'Inject a Clock instead of reading the system time.',
        },
        {
          selector: "CallExpression[callee.object.name='Date'][callee.property.name='now']",
          message: 'Inject a Clock instead of reading the system time.',
        },
        {
          selector: "CallExpression[callee.name='randomUUID']",
          message: 'Inject an IdGenerator instead of generating ids directly.',
        },
        {
          selector: "CallExpression[callee.property.name='randomUUID']",
          message: 'Inject an IdGenerator instead of generating ids directly.',
        },
      ],
    },
  },
  {
    files: ['**/src/domain/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: frameworkAndInfrastructurePackages, message: coreLayerMessage },
            {
              group: ['**/application/**', '**/infra/**'],
              message: 'The domain layer must not depend on outer layers.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['**/src/application/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: frameworkAndInfrastructurePackages, message: coreLayerMessage },
            {
              group: ['**/infra/**'],
              message: 'The application layer must not depend on infrastructure.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['**/*.spec.ts', '**/*.int-spec.ts', '**/*.e2e-spec.ts'],
    ...jest.configs['flat/recommended'],
    rules: {
      ...jest.configs['flat/recommended'].rules,
      'jest/expect-expect': 'error',
      'jest/no-disabled-tests': 'error',
      'jest/no-focused-tests': 'error',
      'jest/no-conditional-expect': 'error',
      'jest/no-conditional-in-test': 'error',
      'jest/no-standalone-expect': 'error',
      'jest/no-identical-title': 'error',
      'jest/no-commented-out-tests': 'error',
      'jest/valid-expect': ['error', { alwaysAwait: true }],
      'jest/unbound-method': 'error',
      '@typescript-eslint/unbound-method': 'off',
      // supertest types response bodies and the Nest HTTP server as `any`; assertions on them are
      // what the tests are for.
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
    },
  },
  prettier,
);
