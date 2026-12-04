import { ConfigValidationError } from '@mall/config';
import { generateKeyPairSync } from 'node:crypto';
import { loadIdentityConfig } from './config';
import { encodeRetiredKeys, publicJwkOf } from './jwt/key-set';

function rsaPem(): string {
  return generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  }).privateKey;
}

const pem = '-----BEGIN PRIVATE KEY-----\nMIIB\n-----END PRIVATE KEY-----\n';

const required = {
  IDENTITY_DATABASE_URL: 'postgresql://identity:secret@127.0.0.1:5432/identity',
  IDENTITY_REDIS_URL: 'redis://:secret@127.0.0.1:6379',
  IDENTITY_RABBITMQ_URL: 'amqp://mall:secret@127.0.0.1:5672',
  IDENTITY_JWT_PRIVATE_KEY: Buffer.from(pem).toString('base64'),
};

describe('loadIdentityConfig', () => {
  it('NFR-G14 NFR-ID07: applies the defaults of the requirements: 15-minute access and 7-day refresh tokens, 30-day sessions', () => {
    expect(loadIdentityConfig(required)).toEqual({
      port: 3001,
      databaseUrl: required.IDENTITY_DATABASE_URL,
      redisUrl: required.IDENTITY_REDIS_URL,
      rabbitmqUrl: required.IDENTITY_RABBITMQ_URL,
      outboxRelayIntervalMs: 1_000,
      logLevel: 'info',
      jwt: {
        privateKeyPem: pem,
        nextPrivateKeyPem: null,
        retiredKeys: [],
        issuer: 'mall-rewards-identity',
        audience: 'mall-rewards',
        accessTokenTtlSeconds: 900,
      },
      session: { refreshTokenTtlMs: 604_800_000, maxLifetimeMs: 2_592_000_000 },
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
      SESSION_MAX_LIFETIME_SECONDS: '3600',
      OUTBOX_RELAY_INTERVAL_MS: '250',
      LOG_LEVEL: 'debug',
    });

    expect(config).toMatchObject({
      port: 4000,
      outboxRelayIntervalMs: 250,
      logLevel: 'debug',
      jwt: { issuer: 'issuer', audience: 'audience', accessTokenTtlSeconds: 60 },
      session: { refreshTokenTtlMs: 120_000, maxLifetimeMs: 3_600_000 },
    });
  });

  it('NFR-ID06: reads the next signing key and the retired public keys', () => {
    const nextPem = '-----BEGIN PRIVATE KEY-----\nNEXT\n-----END PRIVATE KEY-----\n';
    const retired = [
      { jwk: publicJwkOf(rsaPem()), retiredAt: new Date('2026-12-01T12:00:00.000Z') },
    ];

    const config = loadIdentityConfig({
      ...required,
      IDENTITY_JWT_NEXT_PRIVATE_KEY: Buffer.from(nextPem).toString('base64'),
      IDENTITY_JWT_RETIRED_PUBLIC_KEYS: encodeRetiredKeys(retired),
    });

    expect(config.jwt).toMatchObject({ nextPrivateKeyPem: nextPem, retiredKeys: retired });
  });

  it('NFR-ID06: treats empty next and retired keys as none, as .env.example leaves them', () => {
    const config = loadIdentityConfig({
      ...required,
      IDENTITY_JWT_NEXT_PRIVATE_KEY: '',
      IDENTITY_JWT_RETIRED_PUBLIC_KEYS: '',
    });

    expect(config.jwt).toMatchObject({ nextPrivateKeyPem: null, retiredKeys: [] });
  });

  it('NFR-ID06: names the variable and the reason when the retired keys are malformed', () => {
    expect(() =>
      loadIdentityConfig({
        ...required,
        IDENTITY_JWT_RETIRED_PUBLIC_KEYS: Buffer.from('{"keys":1}').toString('base64'),
      }),
    ).toThrow(
      /IDENTITY_JWT_RETIRED_PUBLIC_KEYS: must be base64 of a JWKS of retired keys: .*"keys" array/,
    );
  });

  it('NFR-G14: fails fast naming every missing variable', () => {
    expect(() => loadIdentityConfig({})).toThrow(ConfigValidationError);
    expect(() => loadIdentityConfig({})).toThrow(
      /IDENTITY_DATABASE_URL[\s\S]*IDENTITY_REDIS_URL[\s\S]*IDENTITY_RABBITMQ_URL[\s\S]*IDENTITY_JWT_PRIVATE_KEY/,
    );
  });

  it.each([
    ['a non-Postgres database URL', { IDENTITY_DATABASE_URL: 'mysql://127.0.0.1/identity' }],
    ['a non-Redis cache URL', { IDENTITY_REDIS_URL: 'http://127.0.0.1:6379' }],
    ['a non-AMQP broker URL', { IDENTITY_RABBITMQ_URL: 'http://127.0.0.1:5672' }],
    ['a zero outbox relay interval', { OUTBOX_RELAY_INTERVAL_MS: '0' }],
    ['port 0', { IDENTITY_PORT: '0' }],
    ['port 65536', { IDENTITY_PORT: '65536' }],
    ['a zero token TTL', { ACCESS_TOKEN_TTL_SECONDS: '0' }],
    ['a fractional token TTL', { REFRESH_TOKEN_TTL_SECONDS: '1.5' }],
    ['a zero session lifetime', { SESSION_MAX_LIFETIME_SECONDS: '0' }],
    ['an unknown log level', { LOG_LEVEL: 'verbose' }],
    ['an empty signing key', { IDENTITY_JWT_PRIVATE_KEY: '' }],
    ['a next signing key that is not a PEM', { IDENTITY_JWT_NEXT_PRIVATE_KEY: 'bm90IGEga2V5' }],
    ['a signing key that is not base64', { IDENTITY_JWT_PRIVATE_KEY: pem }],
    [
      'a base64 value that is not a PEM private key',
      { IDENTITY_JWT_PRIVATE_KEY: Buffer.from('-----BEGIN PUBLIC KEY-----').toString('base64') },
    ],
  ])('NFR-G14: rejects %s', (_case, override) => {
    expect(() => loadIdentityConfig({ ...required, ...override })).toThrow(ConfigValidationError);
  });

  it('accepts the port boundaries 1 and 65535 and the rediss and postgres schemes', () => {
    expect(
      loadIdentityConfig({
        ...required,
        IDENTITY_PORT: '1',
        IDENTITY_REDIS_URL: 'rediss://cache:6380',
        IDENTITY_DATABASE_URL: 'postgres://db/identity',
        IDENTITY_RABBITMQ_URL: 'amqps://broker:5671',
      }).port,
    ).toBe(1);
    expect(loadIdentityConfig({ ...required, IDENTITY_PORT: '65535' }).port).toBe(65_535);
  });
});
