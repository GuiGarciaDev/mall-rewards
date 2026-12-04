import { exportJWK, generateKeyPair, type JWK, SignJWT } from 'jose';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { InvalidTokenError, JwtVerifier, remoteJwks } from './jwt-verifier';

describe('remote JWKS', () => {
  let server: Server;
  let url: string;
  let requests = 0;
  let published: JWK[] = [];

  beforeAll(async () => {
    server = createServer((_request, response) => {
      requests += 1;
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ keys: published }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/.well-known/jwks.json`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  async function keyPair(kid: string) {
    const pair = await generateKeyPair('RS256');
    const jwk = { ...(await exportJWK(pair.publicKey)), kid, alg: 'RS256', use: 'sig' };
    const sign = () =>
      new SignJWT({ role: 'CUSTOMER' })
        .setProtectedHeader({ alg: 'RS256', kid })
        .setSubject('user-1')
        .setIssuer('identity')
        .setAudience('mall')
        .setIssuedAt()
        .setExpirationTime('1m')
        .sign(pair.privateKey);
    return { jwk, sign };
  }

  it('NFR-G10: verifies tokens with keys fetched over HTTP and caches the key set', async () => {
    const key = await keyPair('kid-remote');
    published = [key.jwk];
    requests = 0;
    const verifier = new JwtVerifier({
      keys: remoteJwks(url),
      issuer: 'identity',
      audience: 'mall',
    });

    await expect(verifier.verify(await key.sign())).resolves.toEqual({
      id: 'user-1',
      role: 'CUSTOMER',
      sessionId: null,
      issuedAt: expect.any(Date) as unknown,
    });
    await expect(verifier.verify(await key.sign())).resolves.toMatchObject({ id: 'user-1' });
    expect(requests).toBe(1);
  });

  it('NFR-G10: rejects a token whose kid the remote JWKS does not publish', async () => {
    const publishedKey = await keyPair('kid-published');
    const unknownKey = await keyPair('kid-unknown');
    published = [publishedKey.jwk];
    const verifier = new JwtVerifier({
      keys: remoteJwks(url),
      issuer: 'identity',
      audience: 'mall',
    });

    await expect(verifier.verify(await unknownKey.sign())).rejects.toThrow(InvalidTokenError);
  });
});
