import { FixedClock } from '@mall/testing';
import {
  base64url,
  exportJWK,
  exportSPKI,
  generateKeyPair,
  type JSONWebKeySet,
  type JWTPayload,
  SignJWT,
} from 'jose';
import { InvalidTokenError, JwtVerifier, localJwks } from './jwt-verifier';

const ISSUER = 'mall-rewards-identity';
const AUDIENCE = 'mall-rewards';
const NOW = new Date('2026-12-01T12:00:00.000Z');
const nowSeconds = NOW.getTime() / 1000;

interface SigningKey {
  kid: string;
  privateKey: CryptoKey;
  publicKey: CryptoKey;
}

const validClaims = {
  sub: 'user-1',
  role: 'CUSTOMER',
  iss: ISSUER,
  aud: AUDIENCE,
  iat: nowSeconds,
  exp: nowSeconds + 900,
};

async function signingKey(kid: string): Promise<SigningKey> {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  return { kid, privateKey, publicKey };
}

async function keySetOf(...keys: SigningKey[]): Promise<JSONWebKeySet> {
  return {
    keys: await Promise.all(
      keys.map(async ({ kid, publicKey }) => ({
        ...(await exportJWK(publicKey)),
        kid,
        alg: 'RS256',
        use: 'sig',
      })),
    ),
  };
}

function sign(key: SigningKey, payload: JWTPayload = {}): Promise<string> {
  return new SignJWT({ ...validClaims, ...payload })
    .setProtectedHeader({ alg: 'RS256', kid: key.kid })
    .sign(key.privateKey);
}

function unsigned(header: object, payload: object): string {
  const encode = (value: object) => base64url.encode(JSON.stringify(value));
  return `${encode(header)}.${encode(payload)}.`;
}

describe('JwtVerifier', () => {
  let trusted: SigningKey;
  let clock: FixedClock;
  let verifier: JwtVerifier;

  beforeAll(async () => {
    trusted = await signingKey('trusted-kid');
  });

  beforeEach(async () => {
    clock = new FixedClock(NOW);
    verifier = new JwtVerifier({
      keys: localJwks(await keySetOf(trusted)),
      issuer: ISSUER,
      audience: AUDIENCE,
      clock,
    });
  });

  it('NFR-G10: accepts an RS256 token signed by a key from the JWKS', async () => {
    await expect(verifier.verify(await sign(trusted))).resolves.toEqual({
      id: 'user-1',
      role: 'CUSTOMER',
      sessionId: null,
      issuedAt: NOW,
    });
  });

  it('FR-ID14: reads the session the token belongs to from the sid claim', async () => {
    await expect(verifier.verify(await sign(trusted, { sid: 'session-1' }))).resolves.toEqual({
      id: 'user-1',
      role: 'CUSTOMER',
      sessionId: 'session-1',
      issuedAt: NOW,
    });
  });

  it('NFR-G10: rejects a token signed with another key that claims a trusted kid', async () => {
    const attacker = await signingKey(trusted.kid);

    await expect(verifier.verify(await sign(attacker))).rejects.toThrow(InvalidTokenError);
  });

  it('NFR-G10: rejects a token whose kid is not in the JWKS', async () => {
    const unknown = await signingKey('unknown-kid');

    await expect(verifier.verify(await sign(unknown))).rejects.toThrow(InvalidTokenError);
  });

  it('NFR-G10: rejects an unsigned token with alg none', async () => {
    const token = unsigned({ alg: 'none', typ: 'JWT', kid: trusted.kid }, validClaims);

    await expect(verifier.verify(token)).rejects.toThrow(InvalidTokenError);
  });

  it('NFR-G10: rejects an HS256 token that uses the public key as the HMAC secret', async () => {
    const publicPem = await exportSPKI(trusted.publicKey);
    const token = await new SignJWT({ role: 'ADMIN' })
      .setProtectedHeader({ alg: 'HS256', kid: trusted.kid })
      .setSubject('user-1')
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt(nowSeconds)
      .setExpirationTime(nowSeconds + 900)
      .sign(new TextEncoder().encode(publicPem));

    await expect(verifier.verify(token)).rejects.toThrow(InvalidTokenError);
  });

  it('NFR-G10: accepts a token one second before it expires', async () => {
    const token = await sign(trusted);
    clock.set(new Date((nowSeconds + 899) * 1000));

    await expect(verifier.verify(token)).resolves.toMatchObject({ id: 'user-1' });
  });

  it('NFR-G10: rejects a token at the moment it expires', async () => {
    const token = await sign(trusted);
    clock.set(new Date((nowSeconds + 900) * 1000));

    await expect(verifier.verify(token)).rejects.toThrow(InvalidTokenError);
  });

  it.each([
    ['another issuer', { iss: 'someone-else' }],
    ['another audience', { aud: 'another-service' }],
  ])('NFR-G10: rejects a token from %s', async (_case, payload) => {
    await expect(verifier.verify(await sign(trusted, payload))).rejects.toThrow(InvalidTokenError);
  });

  it.each([
    ['without a subject', { sub: '' }],
    ['without a role', { role: undefined }],
    ['with an empty role', { role: '' }],
    ['with a non-string role', { role: 42 }],
    ['with an empty session id', { sid: '' }],
    ['with a non-string session id', { sid: 7 }],
  ])('rejects a token %s', async (_case, payload) => {
    await expect(verifier.verify(await sign(trusted, payload))).rejects.toThrow(InvalidTokenError);
  });

  it('rejects a token without an expiration', async () => {
    const token = await new SignJWT({ role: 'CUSTOMER' })
      .setProtectedHeader({ alg: 'RS256', kid: trusted.kid })
      .setSubject('user-1')
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt(nowSeconds)
      .sign(trusted.privateKey);

    await expect(verifier.verify(token)).rejects.toThrow(InvalidTokenError);
  });

  it('rejects malformed input and keeps the cause', async () => {
    const error = await verifier.verify('not-a-jwt').catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidTokenError);
    expect((error as Error).message).toBe('Invalid access token');
    expect((error as Error).name).toBe('InvalidTokenError');
    expect((error as Error).cause).toBeInstanceOf(Error);
  });

  it('uses the system clock when none is given', async () => {
    const realTime = Math.floor(Date.now() / 1000);
    const token = await new SignJWT({ role: 'CUSTOMER' })
      .setProtectedHeader({ alg: 'RS256', kid: trusted.kid })
      .setSubject('user-1')
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt(realTime)
      .setExpirationTime(realTime + 60)
      .sign(trusted.privateKey);
    const systemVerifier = new JwtVerifier({
      keys: localJwks(await keySetOf(trusted)),
      issuer: ISSUER,
      audience: AUDIENCE,
    });

    await expect(systemVerifier.verify(token)).resolves.toMatchObject({ id: 'user-1' });
  });
});
