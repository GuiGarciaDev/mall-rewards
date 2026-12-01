import { setTimeout as delay } from 'node:timers/promises';

export interface EventuallyOptions {
  timeoutMs?: number;
  intervalMs?: number;
}

export class EventuallyTimeoutError extends Error {
  constructor(timeoutMs: number, lastError: unknown) {
    super(`eventually timed out after ${String(timeoutMs)}ms: ${describe(lastError)}`, {
      cause: lastError,
    });
    this.name = 'EventuallyTimeoutError';
  }
}

export async function eventually<T>(
  assertion: () => T | Promise<T>,
  { timeoutMs = 5_000, intervalMs = 50 }: EventuallyOptions = {},
): Promise<T> {
  if (timeoutMs <= 0 || intervalMs <= 0) {
    throw new RangeError('timeoutMs and intervalMs must be positive');
  }

  const deadline = performance.now() + timeoutMs;

  for (;;) {
    let lastError: unknown;
    try {
      return await assertion();
    } catch (error) {
      lastError = error;
    }

    const remaining = deadline - performance.now();
    if (remaining <= 0) {
      throw new EventuallyTimeoutError(timeoutMs, lastError);
    }
    await delay(Math.min(intervalMs, remaining));
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
