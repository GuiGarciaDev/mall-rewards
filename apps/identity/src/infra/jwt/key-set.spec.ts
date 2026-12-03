import { generateKeyPairSync } from 'node:crypto';
import {
  encodeRetiredKeys,
  JWKS_CACHE_SECONDS,
  parseRetiredKeys,
  publicJwkOf,
  type RetiredPublicKey,
  retentionMs,
  rsaThumbprint,
  SigningKeySet,
} from './key-set';
import { type SigningKey, signingKeyFromPem } from './signing-key';

const NOW = new Date('2026-12-01T12:00:00.000Z');
const RETENTION = retentionMs(900);

function rsaPem(): string {
  return generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  }).privateKey;
}

function retiredAt(retired: Date, pem = rsaPem()): RetiredPublicKey {
  return { jwk: publicJwkOf(pem), retiredAt: retired };
}

function encode(document: unknown): string {
  return Buffer.from(JSON.stringify(document)).toString('base64');
}

const kids = (set: SigningKeySet, at: Date) => set.jwksAt(at).keys.map((key) => key.kid);

describe('SigningKeySet', () => {
  let active: SigningKey;
  let next: SigningKey;

  beforeAll(async () => {
    [active, next] = await Promise.all([signingKeyFromPem(rsaPem()), signingKeyFromPem(rsaPem())]);
  });

  it('NFR-ID06: publishes the active key first, then the next one, before it signs anything', () => {
    const set = new SigningKeySet(active, next, [], RETENTION);

    expect(kids(set, NOW)).toEqual([active.kid, next.kid]);
  });

  it('NFR-ID06: publishes only the active key when there is no next one', () => {
    expect(kids(new SigningKeySet(active, null, [], RETENTION), NOW)).toEqual([active.kid]);
  });

  it('NFR-ID06: keeps a retired key for an access token lifetime plus a JWKS cache period', () => {
    expect(RETENTION).toBe((900 + JWKS_CACHE_SECONDS) * 1000);
    expect(JWKS_CACHE_SECONDS).toBe(300);
  });

  it('NFR-ID06: publishes a retired key until 1 ms before its retention ends, and not at the end', () => {
    const retired = retiredAt(NOW);
    const set = new SigningKeySet(active, null, [retired], RETENTION);

    expect(kids(set, new Date(NOW.getTime() + RETENTION - 1))).toEqual([
      active.kid,
      retired.jwk.kid,
    ]);
    expect(kids(set, new Date(NOW.getTime() + RETENTION))).toEqual([active.kid]);
  });

  it('NFR-ID06: does not publish twice a retired key that is also active or next', () => {
    const set = new SigningKeySet(
      active,
      next,
      [
        { jwk: active.publicJwk, retiredAt: NOW },
        { jwk: next.publicJwk, retiredAt: NOW },
      ],
      RETENTION,
    );

    expect(kids(set, NOW)).toEqual([active.kid, next.kid]);
  });

  it('FR-ID10: every published key, retired ones included, has only public members', () => {
    const set = new SigningKeySet(active, next, [retiredAt(NOW)], RETENTION);

    for (const key of set.jwksAt(NOW).keys) {
      expect(Object.keys(key).sort()).toEqual(['alg', 'e', 'kid', 'kty', 'n', 'use']);
    }
  });
});

describe('retired key encoding', () => {
  it('NFR-ID06: reads nothing from an empty value', () => {
    expect(parseRetiredKeys('')).toEqual([]);
    expect(parseRetiredKeys('  ')).toEqual([]);
    expect(encodeRetiredKeys([])).toBe('');
  });

  it('NFR-ID06: reads back what it wrote, keeping the retirement time', () => {
    const keys = [retiredAt(NOW), retiredAt(new Date('2026-12-02T08:30:00.000Z'))];

    expect(parseRetiredKeys(encodeRetiredKeys(keys))).toEqual(keys);
  });

  it('NFR-ID06: stores public members only', () => {
    const encoded = encodeRetiredKeys([retiredAt(NOW)]);
    const stored = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8')) as {
      keys: object[];
    };

    expect(Object.keys(stored.keys[0] as object).sort()).toEqual([
      'e',
      'kid',
      'kty',
      'n',
      'retiredAt',
    ]);
  });

  it.each([
    ['not JSON', Buffer.from('nope').toString('base64'), /JSON/],
    ['JSON null', encode(null), /"keys" array/],
    ['no keys array', encode({ keys: 'x' }), /"keys" array/],
    ['a key that is not an object', encode({ keys: [null] }), /key 0 must be an RSA public key/],
    [
      'a key that is not RSA',
      encode({ keys: [{ kty: 'EC', n: 'a', e: 'b', kid: 'c', retiredAt: NOW }] }),
      /key 0 must be an RSA/,
    ],
  ])('NFR-ID06: rejects %s', (_case, encoded, message) => {
    expect(() => parseRetiredKeys(encoded)).toThrow(message);
  });

  it('NFR-ID06: rejects a key whose kid is not its thumbprint, or whose retiredAt is not a date', () => {
    const { jwk } = retiredAt(NOW);
    const stored = { kty: 'RSA', n: jwk.n, e: jwk.e, kid: jwk.kid, retiredAt: NOW.toISOString() };

    expect(() =>
      parseRetiredKeys(encode({ keys: [stored, { ...stored, kid: 'forged' }] })),
    ).toThrow('key 1 has a kid that is not its RFC 7638 thumbprint');
    expect(() => parseRetiredKeys(encode({ keys: [{ ...stored, retiredAt: 'soon' }] }))).toThrow(
      'key 0 has an invalid retiredAt',
    );
    expect(() => parseRetiredKeys(encode({ keys: [{ ...stored, kid: 7 }] }))).toThrow(
      'key 0 must be an RSA public key',
    );
    expect(() => parseRetiredKeys(encode({ keys: [{ ...stored, n: 7 }] }))).toThrow(
      'key 0 must be an RSA public key',
    );
  });
});

describe('publicJwkOf', () => {
  it('NFR-ID03: gives the same public key and kid as the key Identity signs with', async () => {
    const pem = rsaPem();

    expect(publicJwkOf(pem)).toEqual((await signingKeyFromPem(pem)).publicJwk);
  });

  it('NFR-ID03: computes the thumbprint over e, kty and n only', () => {
    const { n, e, kid } = publicJwkOf(rsaPem());

    expect(rsaThumbprint({ n: n as string, e: e as string })).toBe(kid);
  });

  it('refuses a key that is not RSA', () => {
    const ec = generateKeyPairSync('ec', {
      namedCurve: 'P-256',
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    }).privateKey;

    expect(() => publicJwkOf(ec)).toThrow('The JWT signing key must be an RSA private key.');
  });
});
