import { z } from 'zod';
import { ConfigValidationError, loadConfig } from './load-config';

const schema = z.object({
  PORT: z.coerce.number().int().min(1).max(65_535),
  DATABASE_URL: z.url(),
  API_SECRET: z.string().min(16),
  LOG_LEVEL: z.enum(['info', 'debug']).default('info'),
});

const validEnv = {
  PORT: '3000',
  DATABASE_URL: 'postgresql://localhost:5432/app',
  API_SECRET: 'a-secret-of-sufficient-length',
};

function problemsOf(env: Record<string, string | undefined>): readonly string[] {
  try {
    loadConfig(schema, env);
  } catch (error) {
    if (error instanceof ConfigValidationError) {
      return error.problems;
    }
    throw error;
  }
  throw new Error('expected loadConfig to throw');
}

describe('loadConfig', () => {
  it('NFR-G14: returns the parsed configuration with coerced values and defaults', () => {
    expect(loadConfig(schema, { ...validEnv, UNRELATED: 'ignored' })).toEqual({
      PORT: 3000,
      DATABASE_URL: 'postgresql://localhost:5432/app',
      API_SECRET: 'a-secret-of-sufficient-length',
      LOG_LEVEL: 'info',
    });
  });

  it('NFR-G14: fails fast listing every invalid variable by name', () => {
    const problems = problemsOf({ PORT: '70000', API_SECRET: 'short' });

    expect(problems).toHaveLength(3);
    expect(problems[0]).toMatch(/^PORT: /);
    expect(problems[1]).toMatch(/^DATABASE_URL: /);
    expect(problems[2]).toMatch(/^API_SECRET: /);
  });

  it('NFR-G12: never includes the received value in the error, so secrets do not leak', () => {
    const secret = 'leaky-secret';
    const thrown = (): unknown => loadConfig(schema, { ...validEnv, API_SECRET: secret });

    expect(thrown).toThrow(ConfigValidationError);
    expect(thrown).not.toThrow(secret);
  });

  it('formats the error message with one line per problem', () => {
    expect(() => loadConfig(schema, { ...validEnv, PORT: 'abc' })).toThrow(
      /^Invalid configuration:\n {2}- PORT: .+$/,
    );
    expect(() => loadConfig(schema, { ...validEnv, PORT: 'abc', API_SECRET: 'x' })).toThrow(
      /^Invalid configuration:\n {2}- PORT: .+\n {2}- API_SECRET: .+$/,
    );
  });

  it('names the error so it is recognizable in logs', () => {
    expect(new ConfigValidationError(['A: missing']).name).toBe('ConfigValidationError');
  });

  it('names the root when the whole input is invalid', () => {
    expect(() => loadConfig(z.string(), {})).toThrow(/- \(root\): /);
  });

  it('reads process.env by default', () => {
    const variable = 'MALL_CONFIG_SPEC_VALUE';
    process.env[variable] = 'from-process';
    try {
      expect(loadConfig(z.object({ [variable]: z.string() }))).toEqual({
        [variable]: 'from-process',
      });
    } finally {
      Reflect.deleteProperty(process.env, variable);
    }
  });
});
