import { ConfigValidationError } from '@mall/config';
import { loadFakeSefazConfig } from './config';

describe('loadFakeSefazConfig', () => {
  it('NFR-FS01: answers at once and never fails by default', () => {
    expect(loadFakeSefazConfig({})).toEqual({
      port: 3100,
      logLevel: 'info',
      behavior: { latencyMs: 0, failureRate: 0, slowMs: 2_000, timeoutMs: 30_000 },
    });
  });

  it('NFR-FS01: reads latency and failure rate from the environment', () => {
    const config = loadFakeSefazConfig({
      FAKE_SEFAZ_PORT: '4000',
      FAKE_SEFAZ_LATENCY_MS: '250',
      FAKE_SEFAZ_FAILURE_RATE: '0.3',
      FAKE_SEFAZ_SLOW_MS: '1500',
      FAKE_SEFAZ_TIMEOUT_MS: '9000',
      LOG_LEVEL: 'warn',
    });

    expect(config).toEqual({
      port: 4000,
      logLevel: 'warn',
      behavior: { latencyMs: 250, failureRate: 0.3, slowMs: 1_500, timeoutMs: 9_000 },
    });
  });

  it.each([
    ['FAKE_SEFAZ_FAILURE_RATE', '1.01'],
    ['FAKE_SEFAZ_FAILURE_RATE', '-0.1'],
    ['FAKE_SEFAZ_LATENCY_MS', '-1'],
    ['FAKE_SEFAZ_LATENCY_MS', '1.5'],
    ['FAKE_SEFAZ_PORT', '0'],
  ])('NFR-G14: refuses %s=%s', (name, value) => {
    expect(() => loadFakeSefazConfig({ [name]: value })).toThrow(ConfigValidationError);
  });

  it.each([
    ['0', 0],
    ['1', 1],
  ])('NFR-FS01: accepts the failure rate %s', (value, rate) => {
    expect(loadFakeSefazConfig({ FAKE_SEFAZ_FAILURE_RATE: value }).behavior.failureRate).toBe(rate);
  });
});
