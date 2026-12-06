import { ACCESS_TOKEN_ALGORITHM } from '@mall/auth';
import type { IdGenerator } from '@mall/kernel';
import { SignJWT } from 'jose';
import type {
  AccessTokenIssuer,
  AccessTokenSubject,
  IssuedAccessToken,
} from '../../application/ports';
import type { SigningKey } from './signing-key';

export interface AccessTokenSettings {
  issuer: string;
  audience: string;
  ttlSeconds: number;
}

export class JoseAccessTokenIssuer implements AccessTokenIssuer {
  constructor(
    private readonly key: SigningKey,
    private readonly settings: AccessTokenSettings,
    private readonly ids: IdGenerator,
  ) {}

  async issue(subject: AccessTokenSubject, issuedAt: Date): Promise<IssuedAccessToken> {
    const issuedAtSeconds = Math.floor(issuedAt.getTime() / 1000);
    const expiresAtSeconds = issuedAtSeconds + this.settings.ttlSeconds;

    const token = await new SignJWT({ role: subject.role, sid: subject.sessionId })
      .setProtectedHeader({ alg: ACCESS_TOKEN_ALGORITHM, kid: this.key.kid, typ: 'JWT' })
      .setSubject(subject.userId)
      .setIssuer(this.settings.issuer)
      .setAudience(this.settings.audience)
      .setIssuedAt(issuedAtSeconds)
      .setExpirationTime(expiresAtSeconds)
      .setJti(this.ids.generate())
      .sign(this.key.privateKey);

    return { token, expiresAt: new Date(expiresAtSeconds * 1000) };
  }
}
