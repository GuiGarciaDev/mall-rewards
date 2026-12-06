import { metricSample } from './metric-sample';

const exposition = [
  '# HELP jobs_total Jobs.',
  '# TYPE jobs_total counter',
  'jobs_total{service="rewards",outcome="issued"} 3',
  'jobs_total{outcome="timeout",service="rewards"} 1',
  'jobs_total_created{outcome="issued"} 9',
  'up 1',
].join('\n');

describe('metricSample', () => {
  it('reads the sample carrying the labels asked for, whatever their order', () => {
    expect(metricSample(exposition, 'jobs_total', { outcome: 'issued' })).toBe(3);
    expect(metricSample(exposition, 'jobs_total', { service: 'rewards', outcome: 'timeout' })).toBe(
      1,
    );
  });

  it('reads a sample without labels', () => {
    expect(metricSample(exposition, 'up')).toBe(1);
  });

  it('is undefined for a value of a label, or a metric, that is not there', () => {
    expect(metricSample(exposition, 'jobs_total', { outcome: 'reversed' })).toBeUndefined();
    expect(metricSample(exposition, 'jobs', { outcome: 'issued' })).toBeUndefined();
    expect(metricSample('', 'up')).toBeUndefined();
  });
});
