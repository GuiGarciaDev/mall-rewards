import type { z } from 'zod';

export class ConfigValidationError extends Error {
  constructor(readonly problems: readonly string[]) {
    super(`Invalid configuration:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`);
    this.name = 'ConfigValidationError';
  }
}

export function loadConfig<Schema extends z.ZodType>(
  schema: Schema,
  env: Record<string, string | undefined> = process.env,
): z.output<Schema> {
  const result = schema.safeParse(env);
  if (result.success) {
    return result.data;
  }

  // Issue messages only: the received value may be a secret and must never reach the logs.
  const problems = result.error.issues.map((issue) => {
    const variable = issue.path.map(String).join('.');
    return `${variable === '' ? '(root)' : variable}: ${issue.message}`;
  });
  throw new ConfigValidationError(problems);
}
