import { loadGatewayConfig } from './config';

const REQUIRED = {
  GATEWAY_REDIS_URL: 'redis://localhost:6379',
  IDENTITY_URL: 'http://identity:3001',
};

describe('gateway config', () => {
  it('NFR-GW06: trusts no proxy by default', () => {
    expect(loadGatewayConfig(REQUIRED).trustedProxies).toEqual([]);
    expect(loadGatewayConfig({ ...REQUIRED, GATEWAY_TRUSTED_PROXIES: '' }).trustedProxies).toEqual(
      [],
    );
  });

  it('NFR-GW06: reads a list of IPv4 and IPv6 addresses and ranges', () => {
    const config = loadGatewayConfig({
      ...REQUIRED,
      GATEWAY_TRUSTED_PROXIES: '172.30.0.0/24, 10.0.0.1,2001:db8::/32 , ::1',
    });

    expect(config.trustedProxies).toEqual(['172.30.0.0/24', '10.0.0.1', '2001:db8::/32', '::1']);
  });

  it.each(['edge-proxy', '172.30.0.0/33', '300.1.1.1', '172.30.0.0/24;10.0.0.1'])(
    'NFR-GW06: refuses to start with the invalid trusted proxy %s',
    (value) => {
      expect(() => loadGatewayConfig({ ...REQUIRED, GATEWAY_TRUSTED_PROXIES: value })).toThrow(
        /GATEWAY_TRUSTED_PROXIES/,
      );
    },
  );
});

describe('rate limit store config', () => {
  it('NFR-GW07: falls back to memory after 3 store failures, retries after 5 s and holds 100,000 windows', () => {
    expect(loadGatewayConfig(REQUIRED).rateLimitStore).toEqual({
      circuitBreaker: { failureThreshold: 3, openDurationMs: 5_000 },
      fallback: { maxEntries: 100_000, sweepIntervalMs: 60_000 },
    });
  });

  it('NFR-GW07: reads the fallback settings from the environment', () => {
    const config = loadGatewayConfig({
      ...REQUIRED,
      GATEWAY_RATE_LIMIT_STORE_FAILURE_THRESHOLD: '2',
      GATEWAY_RATE_LIMIT_STORE_OPEN_MS: '250',
      GATEWAY_RATE_LIMIT_FALLBACK_MAX_ENTRIES: '10',
    });

    expect(config.rateLimitStore).toEqual({
      circuitBreaker: { failureThreshold: 2, openDurationMs: 250 },
      fallback: { maxEntries: 10, sweepIntervalMs: 60_000 },
    });
  });
});
