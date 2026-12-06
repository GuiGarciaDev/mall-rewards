export enum Scenario {
  TIMEOUT = 'timeout',
  ERROR = 'error',
  SLOW = 'slow',
}

const SCENARIOS = new Set<string>(Object.values(Scenario));

export interface BehaviorSettings {
  latencyMs: number;
  failureRate: number;
  slowMs: number;
  timeoutMs: number;
}

export type Behavior =
  | { kind: 'answer'; delayMs: number }
  | { kind: 'error'; delayMs: number }
  | { kind: 'hang'; delayMs: number };

export function isScenario(value: string): value is Scenario {
  return SCENARIOS.has(value);
}

/**
 * NFR-FS02 before NFR-FS01: a forced scenario is deterministic, so it wins over the random failure
 * rate. `random` returns a number in [0, 1).
 */
export function decideBehavior(
  scenario: Scenario | undefined,
  settings: BehaviorSettings,
  random: () => number,
): Behavior {
  switch (scenario) {
    case Scenario.TIMEOUT:
      return { kind: 'hang', delayMs: settings.timeoutMs };
    case Scenario.ERROR:
      return { kind: 'error', delayMs: settings.latencyMs };
    case Scenario.SLOW:
      return { kind: 'answer', delayMs: settings.slowMs };
    case undefined:
      return random() < settings.failureRate
        ? { kind: 'error', delayMs: settings.latencyMs }
        : { kind: 'answer', delayMs: settings.latencyMs };
  }
}
