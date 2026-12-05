import { loadWalletConfig } from './config';

const REQUIRED = {
  WALLET_DATABASE_URL: 'postgresql://wallet:secret@postgres:5432/wallet',
  WALLET_REDIS_URL: 'redis://:secret@redis-wallet:6379',
  WALLET_RABBITMQ_URL: 'amqp://mall:secret@rabbitmq:5672',
  WALLET_JWKS_URL: 'http://identity:3001/.well-known/jwks.json',
};

describe('wallet config', () => {
  it('NFR-WA04: defaults to a 60-second balance cache, a 1-hour retry window and a 1-second relay', () => {
    expect(loadWalletConfig(REQUIRED)).toEqual({
      port: 3003,
      databaseUrl: REQUIRED.WALLET_DATABASE_URL,
      redisUrl: REQUIRED.WALLET_REDIS_URL,
      rabbitmqUrl: REQUIRED.WALLET_RABBITMQ_URL,
      balanceCacheTtlMs: 60_000,
      retryWindowMs: 3_600_000,
      outboxRelayIntervalMs: 1_000,
      logLevel: 'info',
      jwt: {
        jwksUrl: REQUIRED.WALLET_JWKS_URL,
        issuer: 'mall-rewards-identity',
        audience: 'mall-rewards',
      },
    });
  });

  it('NFR-WA04: reads the cache TTL, the retry window and the port', () => {
    expect(
      loadWalletConfig({
        ...REQUIRED,
        BALANCE_CACHE_TTL_MS: '5000',
        WALLET_RETRY_WINDOW_MS: '10000',
        WALLET_PORT: '4003',
      }),
    ).toMatchObject({ port: 4003, balanceCacheTtlMs: 5_000, retryWindowMs: 10_000 });
  });

  it.each([
    ['a database URL that is not Postgres', { WALLET_DATABASE_URL: 'mysql://x/y' }],
    ['a Redis URL that is not Redis', { WALLET_REDIS_URL: 'http://redis' }],
    ['a zero cache TTL', { BALANCE_CACHE_TTL_MS: '0' }],
  ])('NFR-G14: refuses %s', (_case, change) => {
    expect(() => loadWalletConfig({ ...REQUIRED, ...change })).toThrow();
  });
});
