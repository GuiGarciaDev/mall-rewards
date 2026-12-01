import { type Clock, SystemClock } from '@mall/kernel';
import {
  createLocalJWKSet,
  createRemoteJWKSet,
  type JSONWebKeySet,
  jwtVerify,
  type JWTVerifyGetKey,
} from 'jose';

export interface AuthenticatedUser {
  id: string;
  role: string;
}

export interface JwtVerifierOptions {
  keys: JWTVerifyGetKey;
  issuer: string;
  audience: string;
  clock?: Clock;
}

export class InvalidTokenError extends Error {
  constructor(options?: ErrorOptions) {
    super('Invalid access token', options);
    this.name = 'InvalidTokenError';
  }
}

export const ACCESS_TOKEN_ALGORITHM = 'RS256';

export class JwtVerifier {
  private readonly clock: Clock;

  constructor(private readonly options: JwtVerifierOptions) {
    this.clock = options.clock ?? new SystemClock();
  }

  async verify(token: string): Promise<AuthenticatedUser> {
    let payload;
    try {
      ({ payload } = await jwtVerify(token, this.options.keys, {
        algorithms: [ACCESS_TOKEN_ALGORITHM],
        issuer: this.options.issuer,
        audience: this.options.audience,
        currentDate: this.clock.now(),
        requiredClaims: ['sub', 'exp', 'iat'],
      }));
    } catch (error) {
      throw new InvalidTokenError({ cause: error });
    }

    const { sub, role } = payload;
    if (typeof sub !== 'string' || sub === '' || typeof role !== 'string' || role === '') {
      throw new InvalidTokenError();
    }
    return { id: sub, role };
  }
}

export function remoteJwks(url: string): JWTVerifyGetKey {
  return createRemoteJWKSet(new URL(url));
}

export function localJwks(keySet: JSONWebKeySet): JWTVerifyGetKey {
  return createLocalJWKSet(keySet);
}
