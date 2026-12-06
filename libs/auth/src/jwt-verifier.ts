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
  /** The `sid` claim: the login session the token belongs to, absent from tokens without one. */
  sessionId: string | null;
  /** The `iat` claim, whole seconds: what a revocation of every session is compared with. */
  issuedAt: Date;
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

    const { sub, role, sid, iat } = payload;
    if (typeof sub !== 'string' || sub === '' || typeof role !== 'string' || role === '') {
      throw new InvalidTokenError();
    }
    if (sid !== undefined && (typeof sid !== 'string' || sid === '')) {
      throw new InvalidTokenError();
    }
    return { id: sub, role, sessionId: sid ?? null, issuedAt: new Date((iat as number) * 1000) };
  }
}

export function remoteJwks(url: string): JWTVerifyGetKey {
  return createRemoteJWKSet(new URL(url));
}

export function localJwks(keySet: JSONWebKeySet): JWTVerifyGetKey {
  return createLocalJWKSet(keySet);
}
