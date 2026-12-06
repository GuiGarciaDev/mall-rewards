import { renderArchitecture, STEPS } from './architecture-svg';

describe('renderArchitecture', () => {
  const svg = renderArchitecture();

  it('plays the steps one after the other inside the loop', () => {
    STEPS.forEach((step) => {
      expect(step.end).toBeGreaterThan(step.start);
      expect(step.end).toBeLessThan(13);
    });
    const ends = STEPS.map((step) => step.end).slice(0, -1);
    STEPS.slice(1).forEach((step, i) => {
      expect(step.start).toBeGreaterThanOrEqual(ends[i] as number);
    });
  });

  it('shows each caption, label and packet only during its own step', () => {
    const labels = STEPS.map((step) => step.label).filter((label) => typeof label === 'string');
    const secondStart = (STEPS[1] as { start: number }).start;

    for (const step of STEPS) expect(svg).toContain(step.caption);
    for (const label of labels) expect(svg).toContain(`>${label}</text>`);
    expect(labels).toHaveLength(5);
    expect(svg).toContain(`keyTimes="0;${Number((secondStart / 13).toFixed(4))};`);
    expect(svg).toContain('keyPoints="0;0;1;0;0"');
  });

  it('names every service, the broker and the telemetry backends', () => {
    for (const name of [
      'Edge',
      'Gateway',
      'Identity',
      'Purchases',
      'Wallet',
      'Rewards',
      'Fake SEFAZ',
      'Jaeger',
      'Prometheus',
      'Grafana',
    ]) {
      expect(svg).toContain(`>${name}</text>`);
    }
    expect(svg).toContain('RabbitMQ · mall.events');
  });

  it('stops the telemetry flow for readers who ask for reduced motion', () => {
    expect(svg).toContain('@media (prefers-reduced-motion:reduce){.flow{animation:none}}');
  });
});
