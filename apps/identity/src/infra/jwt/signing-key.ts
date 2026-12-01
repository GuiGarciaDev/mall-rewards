import { ACCESS_TOKEN_ALGORITHM } from '@mall/auth';
import { calculateJwkThumbprint, exportJWK, importPKCS8, type JSONWebKeySet, type JWK } from 'jose';
import { createPrivateKey, createPublicKey } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export interface SigningKey {
  kid: string;
  privateKey: CryptoKey;
  publicJwk: JWK;
}

export async function loadSigningKey(privateKeyPath: string): Promise<SigningKey> {
  return signingKeyFromPem(await readFile(privateKeyPath, 'utf8'));
}

export async function signingKeyFromPem(privateKeyPem: string): Promise<SigningKey> {
  const nodePrivateKey = createPrivateKey(privateKeyPem);
  if (nodePrivateKey.asymmetricKeyType !== 'rsa') {
    throw new Error('The JWT signing key must be an RSA private key.');
  }
  const pkcs8 = nodePrivateKey.export({ type: 'pkcs8', format: 'pem' });
  const privateKey = await importPKCS8(pkcs8, ACCESS_TOKEN_ALGORITHM);

  const { n, e, kty } = await exportJWK(createPublicKey(nodePrivateKey));
  const thumbprintInput = { kty: kty as string, n: n as string, e: e as string };
  const kid = await calculateJwkThumbprint(thumbprintInput);
  const publicJwk: JWK = { ...thumbprintInput, kid, alg: ACCESS_TOKEN_ALGORITHM, use: 'sig' };

  return { kid, privateKey, publicJwk };
}

export function jwksOf(key: SigningKey): JSONWebKeySet {
  return { keys: [key.publicJwk] };
}
