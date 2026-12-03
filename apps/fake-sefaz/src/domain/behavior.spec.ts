import { decideBehavior, isScenario, Scenario } from './behavior';

const SETTINGS = { latencyMs: 50, failureRate: 0, slowMs: 2_000, timeoutMs: 30_000 };

describe('decideBehavior', () => {
  it.each([
    [Scenario.TIMEOUT, { kind: 'hang', delayMs: 30_000 }],
    [Scenario.ERROR, { kind: 'error', delayMs: 50 }],
    [Scenario.SLOW, { kind: 'answer', delayMs: 2_000 }],
  ])('NFR-FS02: the %s scenario always behaves the same', (scenario, behavior) => {
    expect(decideBehavior(scenario, { ...SETTINGS, failureRate: 1 }, () => 0)).toEqual(behavior);
    expect(decideBehavior(scenario, SETTINGS, () => 0.99)).toEqual(behavior);
  });

  it('NFR-FS01: answers after the configured latency when no scenario is forced', () => {
    expect(decideBehavior(undefined, SETTINGS, () => 0)).toEqual({ kind: 'answer', delayMs: 50 });
  });

  it.each([
    [0.25, 0.249_999, 'error'],
    [0.25, 0.25, 'answer'],
    [1, 0.999_999, 'error'],
    [0, 0, 'answer'],
  ])('NFR-FS01: with failure rate %d, a random draw of %d gives %s', (failureRate, draw, kind) => {
    expect(decideBehavior(undefined, { ...SETTINGS, failureRate }, () => draw)).toEqual({
      kind,
      delayMs: 50,
    });
  });

  it.each([
    ['timeout', true],
    ['error', true],
    ['slow', true],
    ['TIMEOUT', false],
    ['', false],
    ['crash', false],
  ])('NFR-FS02: "%s" is a scenario: %s', (value, expected) => {
    expect(isScenario(value)).toBe(expected);
  });
});
