export interface BackoffSettings {
  baseMs: number;
  maxMs: number;
}

/**
 * Exponential with equal jitter: half of the step fixed, half random, so the instances retrying
 * after the same failure spread out instead of hitting the broker or database together.
 */
export function backoffDelay(
  attempt: number,
  settings: BackoffSettings,
  random: () => number = Math.random,
): number {
  const step = Math.min(settings.maxMs, settings.baseMs * 2 ** (attempt - 1));
  return step / 2 + random() * (step / 2);
}
