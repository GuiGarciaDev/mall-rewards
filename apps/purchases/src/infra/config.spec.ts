import { loadPurchasesConfig } from './config';

const REQUIRED = {
  PURCHASES_DATABASE_URL: 'postgresql://purchases:secret@postgres:5432/purchases',
  PURCHASES_RABBITMQ_URL: 'amqp://mall:secret@rabbitmq:5672',
  PURCHASES_JWKS_URL: 'http://identity:3001/.well-known/jwks.json',
  SEFAZ_URL: 'http://fake-sefaz:4000/',
};

describe('purchases config', () => {
  it('NFR-PU06: defaults to a 15-minute retry interval and a 48-hour window', () => {
    expect(loadPurchasesConfig(REQUIRED)).toEqual({
      port: 3002,
      databaseUrl: REQUIRED.PURCHASES_DATABASE_URL,
      rabbitmqUrl: REQUIRED.PURCHASES_RABBITMQ_URL,
      outboxRelayIntervalMs: 1_000,
      logLevel: 'info',
      jwt: {
        jwksUrl: REQUIRED.PURCHASES_JWKS_URL,
        issuer: 'mall-rewards-identity',
        audience: 'mall-rewards',
      },
      sefaz: { baseUrl: 'http://fake-sefaz:4000', timeoutMs: 3_000 },
      validation: { retryIntervalMs: 900_000, retryWindowMs: 172_800_000 },
    });
  });

  it('NFR-PU06 NFR-PU05: reads the retry interval, window and relay interval', () => {
    expect(
      loadPurchasesConfig({
        ...REQUIRED,
        VALIDATION_RETRY_INTERVAL_MS: '1000',
        VALIDATION_RETRY_WINDOW_MS: '4000',
        OUTBOX_RELAY_INTERVAL_MS: '100',
        PURCHASES_PORT: '4002',
      }),
    ).toMatchObject({
      port: 4002,
      outboxRelayIntervalMs: 100,
      validation: { retryIntervalMs: 1_000, retryWindowMs: 4_000 },
    });
  });

  it.each([
    ['PURCHASES_DATABASE_URL', 'mysql://x'],
    ['PURCHASES_RABBITMQ_URL', 'http://rabbitmq'],
    ['PURCHASES_JWKS_URL', 'ftp://identity/jwks'],
    ['SEFAZ_URL', 'not a url'],
    ['VALIDATION_RETRY_INTERVAL_MS', '0'],
    ['VALIDATION_RETRY_WINDOW_MS', '-1'],
  ])('refuses %s=%s', (name, value) => {
    expect(() => loadPurchasesConfig({ ...REQUIRED, [name]: value })).toThrow(name);
  });

  it.each(Object.keys(REQUIRED))('requires %s', (name) => {
    const env = Object.fromEntries(Object.entries(REQUIRED).filter(([key]) => key !== name));

    expect(() => loadPurchasesConfig(env)).toThrow(name);
  });
});
