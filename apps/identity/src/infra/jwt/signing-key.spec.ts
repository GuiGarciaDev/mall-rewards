import { FixedClock, SequentialIdGenerator } from '@mall/testing';
import { createLocalJWKSet, jwtVerify } from 'jose';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { JoseAccessTokenIssuer } from './jose-access-token-issuer';
import { jwksOf, loadSigningKey, signingKeyFromPem } from './signing-key';

function pem(type: 'rsa' | 'ec', format: 'pkcs8' | 'pkcs1' = 'pkcs8'): string {
  const pair =
    type === 'rsa'
      ? generateKeyPairSync('rsa', {
          modulusLength: 2048,
          privateKeyEncoding: { type: format, format: 'pem' },
          publicKeyEncoding: { type: 'spki', format: 'pem' },
        })
      : generateKeyPairSync('ec', {
          namedCurve: 'P-256',
          privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
          publicKeyEncoding: { type: 'spki', format: 'pem' },
        });
  return pair.privateKey;
}

describe('signing key', () => {
  const rsaPem = pem('rsa');

  it('NFR-ID03: the kid is the RFC 7638 thumbprint of the public key', async () => {
    const key = await signingKeyFromPem(rsaPem);

    const canonical = JSON.stringify({ e: key.publicJwk.e, kty: 'RSA', n: key.publicJwk.n });
    const expected = createHash('sha256').update(canonical).digest('base64url');
    expect(key.kid).toBe(expected);
  });

  it('FR-ID10: the JWKS exposes only public members', async () => {
    const key = await signingKeyFromPem(rsaPem);

    const jwks = jwksOf(key);

    expect(jwks.keys).toHaveLength(1);
    expect(Object.keys(jwks.keys[0] as object).sort()).toEqual([
      'alg',
      'e',
      'kid',
      'kty',
      'n',
      'use',
    ]);
    expect(jwks.keys[0]).toMatchObject({ kty: 'RSA', alg: 'RS256', use: 'sig', kid: key.kid });
  });

  it('accepts a PKCS#1 RSA key as well', async () => {
    const pkcs1 = pem('rsa', 'pkcs1');

    await expect(signingKeyFromPem(pkcs1)).resolves.toHaveProperty('kid');
  });

  it('refuses a key that is not RSA', async () => {
    await expect(signingKeyFromPem(pem('ec'))).rejects.toThrow(
      'The JWT signing key must be an RSA private key.',
    );
  });

  it('loads the key from a file', async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'identity-key-'));
    const file = path.join(directory, 'jwt-private.pem');
    writeFileSync(file, rsaPem);

    const fromFile = await loadSigningKey(file);

    expect(fromFile.kid).toBe((await signingKeyFromPem(rsaPem)).kid);
  });

  it('FR-ID03: issues RS256 tokens with the kid, claims and expiry verifiable through the JWKS', async () => {
    const key = await signingKeyFromPem(rsaPem);
    const issuedAt = new Date('2026-12-01T12:00:00.900Z');
    const issuer = new JoseAccessTokenIssuer(
      key,
      { issuer: 'identity', audience: 'mall', ttlSeconds: 900 },
      new SequentialIdGenerator(),
    );

    const issued = await issuer.issue({ userId: 'user-1', role: 'CUSTOMER' }, issuedAt);

    expect(issued.expiresAt).toEqual(new Date('2026-12-01T12:15:00.000Z'));
    const { payload, protectedHeader } = await jwtVerify(
      issued.token,
      createLocalJWKSet(jwksOf(key)),
      {
        algorithms: ['RS256'],
        issuer: 'identity',
        audience: 'mall',
        currentDate: new FixedClock(issuedAt).now(),
      },
    );
    expect(protectedHeader).toEqual({ alg: 'RS256', kid: key.kid, typ: 'JWT' });
    expect(payload).toEqual({
      sub: 'user-1',
      role: 'CUSTOMER',
      iss: 'identity',
      aud: 'mall',
      iat: 1_796_126_400,
      exp: 1_796_127_300,
      jti: '00000000-0000-4000-8000-000000000001',
    });
  });
});
