import { ConfigValidationError } from '@mall/config';
import { loadIdentityConfig } from './config';

const required = {
  IDENTITY_DATABASE_URL: 'postgresql://identity:secret@127.0.0.1:5432/identity',
  REDIS_URL: 'redis://:secret@127.0.0.1:6379',
  IDENTITY_JWT_PRIVATE_KEY_PATH: 'keys/identity/jwt-private.pem',
};

describe('loadIdentityConfig', () => {
  it('NFR-G14: applies the defaults of the requirements: 15-minute access and 7-day refresh tokens', () => {
    expect(loadIdentityConfig(required)).toEqual({
      port: 3001,
      databaseUrl: required.IDENTITY_DATABASE_URL,
      redisUrl: required.REDIS_URL,
      logLevel: 'info',
      jwt: {
        privateKeyPath: required.IDENTITY_JWT_PRIVATE_KEY_PATH,
        issuer: 'mall-rewards-identity',
        audience: 'mall-rewards',
        accessTokenTtlSeconds: 900,
      },
      refreshTokenTtlSeconds: 604_800,
    });
  });

  it('NFR-G14: reads every overridable value', () => {
    const config = loadIdentityConfig({
      ...required,
      IDENTITY_PORT: '4000',
      JWT_ISSUER: 'issuer',
      JWT_AUDIENCE: 'audience',
      ACCESS_TOKEN_TTL_SECONDS: '60',
      REFRESH_TOKEN_TTL_SECONDS: '120',
      LOG_LEVEL: 'debug',
    });

    expect(config).toMatchObject({
      port: 4000,
      logLevel: 'debug',
      jwt: { issuer: 'issuer', audience: 'audience', accessTokenTtlSeconds: 60 },
      refreshTokenTtlSeconds: 120,
    });
  });

  it('NFR-G14: fails fast naming every missing variable', () => {
    expect(() => loadIdentityConfig({})).toThrow(ConfigValidationError);
    expect(() => loadIdentityConfig({})).toThrow(
      /IDENTITY_DATABASE_URL[\s\S]*REDIS_URL[\s\S]*IDENTITY_JWT_PRIVATE_KEY_PATH/,
    );
  });

  it.each([
    ['a non-Postgres database URL', { IDENTITY_DATABASE_URL: 'mysql://127.0.0.1/identity' }],
    ['a non-Redis cache URL', { REDIS_URL: 'http://127.0.0.1:6379' }],
    ['port 0', { IDENTITY_PORT: '0' }],
    ['port 65536', { IDENTITY_PORT: '65536' }],
    ['a zero token TTL', { ACCESS_TOKEN_TTL_SECONDS: '0' }],
    ['a fractional token TTL', { REFRESH_TOKEN_TTL_SECONDS: '1.5' }],
    ['an unknown log level', { LOG_LEVEL: 'verbose' }],
    ['an empty key path', { IDENTITY_JWT_PRIVATE_KEY_PATH: '' }],
  ])('NFR-G14: rejects %s', (_case, override) => {
    expect(() => loadIdentityConfig({ ...required, ...override })).toThrow(ConfigValidationError);
  });

  it('accepts the port boundaries 1 and 65535 and the rediss and postgres schemes', () => {
    expect(
      loadIdentityConfig({
        ...required,
        IDENTITY_PORT: '1',
        REDIS_URL: 'rediss://cache:6380',
        IDENTITY_DATABASE_URL: 'postgres://db/identity',
      }).port,
    ).toBe(1);
    expect(loadIdentityConfig({ ...required, IDENTITY_PORT: '65535' }).port).toBe(65_535);
  });
});
