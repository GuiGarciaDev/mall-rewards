import { createHash, createPrivateKey, createPublicKey } from 'node:crypto';
import type { JSONWebKeySet, JWK } from 'jose';
import type { SigningKey } from './signing-key';

// Kept free of workspace packages: the rotation script imports it on the host, before any build.

/** How long the JWKS endpoint lets clients cache it; it also delays when a retired key may go. */
export const JWKS_CACHE_SECONDS = 300;

export interface RetiredPublicKey {
  jwk: JWK;
  retiredAt: Date;
}

/**
 * The keys Identity publishes: the one it signs with, the next one, published ahead so every
 * verifier already holds it when it becomes active, and the retired ones, kept until the last
 * token they signed has expired and no cached copy of the JWKS can still lack the new key.
 */
export class SigningKeySet {
  constructor(
    readonly active: SigningKey,
    private readonly next: SigningKey | null,
    private readonly retired: readonly RetiredPublicKey[],
    private readonly retentionMs: number,
  ) {}

  jwksAt(now: Date): JSONWebKeySet {
    const current = [this.active, ...(this.next === null ? [] : [this.next])].map(
      (key) => key.publicJwk,
    );
    const published = new Set(current.map((jwk) => jwk.kid));
    const retired = this.retired
      .filter(({ jwk, retiredAt }) => {
        const stillNeeded = now.getTime() < retiredAt.getTime() + this.retentionMs;
        return stillNeeded && !published.has(jwk.kid);
      })
      .map(({ jwk }) => jwk);
    return { keys: [...current, ...retired] };
  }
}

/** A retired key is kept for one access token lifetime plus one JWKS cache period. */
export function retentionMs(accessTokenTtlSeconds: number): number {
  return (accessTokenTtlSeconds + JWKS_CACHE_SECONDS) * 1000;
}

/** RFC 7638 thumbprint of an RSA public key, the kid of every key Identity publishes. */
export function rsaThumbprint(jwk: { e: string; n: string }): string {
  const canonical = JSON.stringify({ e: jwk.e, kty: 'RSA', n: jwk.n });
  return createHash('sha256').update(canonical).digest('base64url');
}

export function publicJwkOf(privateKeyPem: string): JWK {
  const { n, e } = createPublicKey(createPrivateKey(privateKeyPem)).export({ format: 'jwk' });
  if (n === undefined || e === undefined) {
    throw new Error('The JWT signing key must be an RSA private key.');
  }
  return { kty: 'RSA', n, e, kid: rsaThumbprint({ n, e }), alg: 'RS256', use: 'sig' };
}

interface StoredRetiredKey {
  kty: 'RSA';
  n: string;
  e: string;
  kid: string;
  retiredAt: string;
}

/** Reads `IDENTITY_JWT_RETIRED_PUBLIC_KEYS`: base64 of `{"keys": [jwk + retiredAt, ...]}`. */
export function parseRetiredKeys(encoded: string): RetiredPublicKey[] {
  if (encoded.trim() === '') {
    return [];
  }
  const document: unknown = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'));
  const keys = (document as { keys?: unknown } | null)?.keys;
  if (!Array.isArray(keys)) {
    throw new Error('expected a JSON object with a "keys" array');
  }
  return keys.map((key: unknown, index) => toRetiredKey(key, index));
}

export function encodeRetiredKeys(keys: readonly RetiredPublicKey[]): string {
  if (keys.length === 0) {
    return '';
  }
  const stored: StoredRetiredKey[] = keys.map(({ jwk, retiredAt }) => ({
    kty: 'RSA',
    n: jwk.n as string,
    e: jwk.e as string,
    kid: jwk.kid as string,
    retiredAt: retiredAt.toISOString(),
  }));
  return Buffer.from(JSON.stringify({ keys: stored })).toString('base64');
}

function toRetiredKey(value: unknown, index: number): RetiredPublicKey {
  const key = value as Partial<Record<keyof StoredRetiredKey, unknown>> | null;
  const { kty, n, e, kid, retiredAt } = key ?? {};
  if (
    kty !== 'RSA' ||
    typeof n !== 'string' ||
    typeof e !== 'string' ||
    typeof kid !== 'string' ||
    typeof retiredAt !== 'string'
  ) {
    throw new Error(`key ${String(index)} must be an RSA public key with kid and retiredAt`);
  }
  if (kid !== rsaThumbprint({ n, e })) {
    throw new Error(`key ${String(index)} has a kid that is not its RFC 7638 thumbprint`);
  }
  const retiredAtDate = new Date(retiredAt);
  if (Number.isNaN(retiredAtDate.getTime())) {
    throw new Error(`key ${String(index)} has an invalid retiredAt`);
  }
  return {
    jwk: { kty: 'RSA', n, e, kid, alg: 'RS256', use: 'sig' },
    retiredAt: retiredAtDate,
  };
}
