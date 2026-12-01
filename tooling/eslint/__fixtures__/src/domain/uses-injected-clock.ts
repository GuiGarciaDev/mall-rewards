export interface Clock {
  now(): Date;
}

export function expiresAt(clock: Clock, ttlMs: number): Date {
  return new Date(clock.now().getTime() + ttlMs);
}
