import {
  AllSessionsRevoked,
  type Outgoing,
  outgoing,
  SessionRevoked,
  type SESSION_REVOCATION_REASONS,
  UserRegistered,
} from '@mall/contracts';
import type { Clock, IdGenerator } from '@mall/kernel';
import { Cpf } from '../domain/cpf';
import { Email } from '../domain/email';
import { InvalidEmailError } from '../domain/errors';
import { PasswordPolicy } from '../domain/password-policy';
import type { Role } from '../domain/role';
import { User } from '../domain/user';
import { FIRST_DELAY_MS, LoginThrottle } from '../domain/login-throttle';
import {
  InvalidCredentialsError,
  InvalidRefreshTokenError,
  LoginThrottledError,
  RefreshTokenReusedError,
  SessionNotFoundError,
  UserAlreadyExistsError,
  UserNotFoundError,
} from './errors';
import type { RefreshSession } from '../domain/refresh-session';
import type {
  EventOutbox,
  LoginAttemptStore,
  PasswordHasher,
  RefreshSessionStore,
  TokenHasher,
  UserRepository,
} from './ports';
import { RefreshToken } from './refresh-token';
import type { SessionPolicy, SessionTokens, TokenPair } from './session-tokens';

// Each lost race means another attempt was counted first; past this many, the caller waits.
const MAX_CLAIM_ATTEMPTS = 10;

type RevocationReason = (typeof SESSION_REVOCATION_REASONS)[number];

/** FR-ID12 */
function userRegistered(user: User): Outgoing {
  return outgoing(UserRegistered, {
    userId: user.id,
    role: user.role,
    cpf: user.cpf?.value ?? null,
    registeredAt: user.createdAt.toISOString(),
  });
}

/** FR-ID15 */
function sessionRevoked(session: RefreshSession, reason: RevocationReason, at: Date): Outgoing {
  return outgoing(SessionRevoked, {
    userId: session.userId,
    sessionId: session.sessionId,
    reason,
    revokedAt: at.toISOString(),
  });
}

export interface RegisterCustomerInput {
  name: string;
  email: string;
  cpf: string;
  password: string;
}

export class RegisterCustomer {
  constructor(
    private readonly users: UserRepository,
    private readonly hasher: PasswordHasher,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  async execute(input: RegisterCustomerInput): Promise<{ id: string }> {
    const email = Email.create(input.email);
    const cpf = Cpf.create(input.cpf);
    PasswordPolicy.assert(input.password);

    const user = User.registerCustomer({
      id: this.ids.generate(),
      name: input.name,
      email,
      cpf,
      passwordHash: await this.hasher.hash(input.password),
      now: this.clock.now(),
    });
    await this.users.add(user, [userRegistered(user)]);
    return { id: user.id };
  }
}

export interface LoginInput {
  email: string;
  password: string;
  userAgent?: string | null;
}

export class Login {
  private dummyHash: Promise<string> | undefined;

  constructor(
    private readonly users: UserRepository,
    private readonly hasher: PasswordHasher,
    private readonly attempts: LoginAttemptStore,
    private readonly tokenHasher: TokenHasher,
    private readonly sessionTokens: SessionTokens,
    private readonly clock: Clock,
  ) {}

  async execute(input: LoginInput): Promise<TokenPair> {
    const email = parseEmail(input.email);
    // Keyed by what was typed, whether or not an account has it, so the delay reveals nothing.
    const throttleKey = this.tokenHasher.hash(
      `login:${email?.value ?? input.email.trim().toLowerCase()}`,
    );
    await this.claimAttempt(throttleKey);

    const user = email === null ? null : await this.users.findByEmail(email);
    if (user === null) {
      // Same hashing cost as a wrong password, so response times do not reveal which emails exist.
      await this.hasher.verify(await this.timingEqualizer(), input.password);
      throw new InvalidCredentialsError();
    }
    if (!(await this.hasher.verify(user.passwordHash, input.password))) {
      throw new InvalidCredentialsError();
    }

    await this.attempts.clear(throttleKey);
    return this.sessionTokens.start(user, { userAgent: input.userAgent ?? null });
  }

  private async claimAttempt(key: string): Promise<void> {
    for (let attempt = 0; attempt < MAX_CLAIM_ATTEMPTS; attempt += 1) {
      const stored = await this.attempts.find(key);
      const decision = LoginThrottle.attempt(stored, this.clock.now());
      if (!decision.allowed) {
        throw new LoginThrottledError(decision.retryAfterMs);
      }
      if (await this.attempts.replace(key, stored, decision.claimed)) {
        return;
      }
    }
    throw new LoginThrottledError(FIRST_DELAY_MS);
  }

  private timingEqualizer(): Promise<string> {
    this.dummyHash ??= this.hasher.hash('timing-equalizer-password-1');
    return this.dummyHash;
  }
}

export interface RefreshSessionInput {
  refreshToken: string;
}

export class RefreshUserSession {
  constructor(
    private readonly users: UserRepository,
    private readonly sessions: RefreshSessionStore,
    private readonly sessionTokens: SessionTokens,
    private readonly tokenHasher: TokenHasher,
    private readonly clock: Clock,
    private readonly policy: SessionPolicy,
    private readonly events: EventOutbox,
  ) {}

  async execute(input: RefreshSessionInput): Promise<TokenPair> {
    const parsed = RefreshToken.parse(input.refreshToken);
    if (parsed === null) {
      throw new InvalidRefreshTokenError();
    }
    const session = await this.sessions.find(parsed.familyId);
    if (session === null) {
      throw new InvalidRefreshTokenError();
    }

    const now = this.clock.now();
    const status = session.statusOf(this.tokenHasher.hash(input.refreshToken), now);
    if (status === 'reused') {
      await this.revokeReused(session, now);
    }
    if (status === 'expired') {
      await this.sessions.revoke(session.familyId);
      throw new InvalidRefreshTokenError();
    }

    const user = await this.users.findById(session.userId);
    if (user === null) {
      await this.sessions.revoke(session.familyId);
      throw new InvalidRefreshTokenError();
    }

    const refresh = this.sessionTokens.newRefreshToken(session.familyId);
    const next = session.rotate(refresh.hash, now, this.policy);
    if (!(await this.sessions.replace(session, next))) {
      // Another request rotated the same token first: two uses of one token is a reuse.
      await this.revokeReused(session, now);
    }
    return this.sessionTokens.pair(user, refresh.token, next, now);
  }

  /** FR-ID05: the whole family goes, and its access tokens with it (NFR-GW08). */
  private async revokeReused(session: RefreshSession, now: Date): Promise<never> {
    await this.events.add([sessionRevoked(session, 'REFRESH_TOKEN_REUSE', now)]);
    await this.sessions.revoke(session.familyId);
    throw new RefreshTokenReusedError('The refresh token was already used; session revoked.');
  }
}

export class Logout {
  constructor(
    private readonly sessions: RefreshSessionStore,
    private readonly events: EventOutbox,
    private readonly clock: Clock,
  ) {}

  async execute(input: RefreshSessionInput): Promise<void> {
    const parsed = RefreshToken.parse(input.refreshToken);
    if (parsed === null) {
      return;
    }
    const session = await this.sessions.find(parsed.familyId);
    if (session !== null) {
      await this.events.add([sessionRevoked(session, 'LOGOUT', this.clock.now())]);
    }
    await this.sessions.revoke(parsed.familyId);
  }
}

export class LogoutAll {
  constructor(
    private readonly sessions: RefreshSessionStore,
    private readonly events: EventOutbox,
    private readonly clock: Clock,
  ) {}

  /**
   * Besides the per-user revocation time, each session gets its own event: the gateway compares
   * the time with the token's `iat`, whole seconds, so a token issued in the same second as the
   * revocation is only caught by its `sid`.
   */
  async execute(input: { userId: string }): Promise<void> {
    const now = this.clock.now();
    const sessions = await this.sessions.listForUser(input.userId);
    await this.events.add([
      ...sessions.map((session) => sessionRevoked(session, 'LOGOUT_ALL', now)),
      outgoing(AllSessionsRevoked, { userId: input.userId, revokedAt: now.toISOString() }),
    ]);
    await this.sessions.revokeAllForUser(input.userId);
  }
}

export interface SessionView {
  id: string;
  createdAt: Date;
  lastUsedAt: Date;
  userAgent: string | null;
  current: boolean;
}

export interface SessionOwner {
  userId: string;
  /** The session of the access token making the request, when it carries one. */
  currentSessionId: string | null;
}

export class ListSessions {
  constructor(
    private readonly sessions: RefreshSessionStore,
    private readonly clock: Clock,
  ) {}

  async execute(input: SessionOwner): Promise<SessionView[]> {
    const now = this.clock.now().getTime();
    const active = (await this.sessions.listForUser(input.userId)).filter(
      (session) => session.expiresAt.getTime() > now,
    );
    return active
      .sort(
        (a, b) =>
          b.lastUsedAt.getTime() - a.lastUsedAt.getTime() || a.sessionId.localeCompare(b.sessionId),
      )
      .map((session) => ({
        id: session.sessionId,
        createdAt: session.startedAt,
        lastUsedAt: session.lastUsedAt,
        userAgent: session.userAgent,
        current: session.sessionId === input.currentSessionId,
      }));
  }
}

export class RevokeSession {
  constructor(
    private readonly sessions: RefreshSessionStore,
    private readonly events: EventOutbox,
    private readonly clock: Clock,
  ) {}

  /** @throws SessionNotFoundError when the user has no such session, including another user's. */
  async execute(input: { userId: string; sessionId: string }): Promise<void> {
    const owned = (await this.sessions.listForUser(input.userId)).find(
      (session) => session.sessionId === input.sessionId,
    );
    if (owned === undefined) {
      throw new SessionNotFoundError();
    }
    await this.events.add([sessionRevoked(owned, 'REVOKED_BY_USER', this.clock.now())]);
    await this.sessions.revoke(owned.familyId);
  }
}

export interface UserView {
  id: string;
  name: string;
  email: string;
  cpf: string | null;
  role: Role;
  createdAt: Date;
}

export class GetMe {
  constructor(private readonly users: UserRepository) {}

  async execute(input: { userId: string }): Promise<UserView> {
    const user = await this.users.findById(input.userId);
    if (user === null) {
      throw new UserNotFoundError();
    }
    return {
      id: user.id,
      name: user.name,
      email: user.email.value,
      cpf: user.cpf?.formatted ?? null,
      role: user.role,
      createdAt: user.createdAt,
    };
  }
}

export interface EnsureAdminInput {
  name: string;
  email: string;
  password: string;
}

export class EnsureAdmin {
  constructor(
    private readonly users: UserRepository,
    private readonly hasher: PasswordHasher,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  async execute(input: EnsureAdminInput): Promise<{ id: string; created: boolean }> {
    const email = Email.create(input.email);
    const existing = await this.users.findByEmail(email);
    if (existing !== null) {
      return { id: existing.id, created: false };
    }

    PasswordPolicy.assert(input.password);
    const admin = User.createAdmin({
      id: this.ids.generate(),
      name: input.name,
      email,
      passwordHash: await this.hasher.hash(input.password),
      now: this.clock.now(),
    });
    try {
      await this.users.add(admin, [userRegistered(admin)]);
    } catch (error) {
      if (error instanceof UserAlreadyExistsError) {
        const winner = await this.users.findByEmail(email);
        if (winner !== null) {
          return { id: winner.id, created: false };
        }
      }
      throw error;
    }
    return { id: admin.id, created: true };
  }
}

function parseEmail(raw: string): Email | null {
  try {
    return Email.create(raw);
  } catch (error) {
    if (error instanceof InvalidEmailError) {
      return null;
    }
    throw error;
  }
}
