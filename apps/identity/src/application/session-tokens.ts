import type { Clock, IdGenerator } from '@mall/kernel';
import { RefreshSession, type SessionLifetime } from '../domain/refresh-session';
import type { User } from '../domain/user';
import type { AccessTokenIssuer, RefreshSessionStore, SecretGenerator, TokenHasher } from './ports';
import { RefreshToken } from './refresh-token';

export interface TokenPair {
  accessToken: string;
  accessTokenExpiresAt: Date;
  refreshToken: string;
  refreshTokenExpiresAt: Date;
}

export type SessionPolicy = SessionLifetime;

export interface LoginContext {
  userAgent: string | null;
}

export interface NewRefreshToken {
  token: string;
  hash: string;
}

export class SessionTokens {
  constructor(
    private readonly sessions: RefreshSessionStore,
    private readonly accessTokens: AccessTokenIssuer,
    private readonly tokenHasher: TokenHasher,
    private readonly secrets: SecretGenerator,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
    private readonly policy: SessionPolicy,
  ) {}

  async start(user: User, context: LoginContext): Promise<TokenPair> {
    const now = this.clock.now();
    const familyId = this.ids.generate();
    const refresh = this.newRefreshToken(familyId);
    const session = RefreshSession.start({
      familyId,
      sessionId: this.ids.generate(),
      userId: user.id,
      tokenHash: refresh.hash,
      userAgent: context.userAgent,
      now,
      lifetime: this.policy,
    });
    await this.sessions.create(session);
    return this.pair(user, refresh.token, session, now);
  }

  newRefreshToken(familyId: string): NewRefreshToken {
    const token = RefreshToken.compose(familyId, this.secrets.generate());
    return { token, hash: this.tokenHasher.hash(token) };
  }

  async pair(
    user: User,
    refreshToken: string,
    session: RefreshSession,
    now: Date,
  ): Promise<TokenPair> {
    const access = await this.accessTokens.issue(
      { userId: user.id, role: user.role, sessionId: session.sessionId },
      now,
    );
    return {
      accessToken: access.token,
      accessTokenExpiresAt: access.expiresAt,
      refreshToken,
      refreshTokenExpiresAt: session.expiresAt,
    };
  }
}
