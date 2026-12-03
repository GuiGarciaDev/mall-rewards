import type { Clock, IdGenerator } from '@mall/kernel';
import { Cpf } from '../domain/cpf';
import { Email } from '../domain/email';
import { InvalidEmailError } from '../domain/errors';
import { PasswordPolicy } from '../domain/password-policy';
import type { Role } from '../domain/role';
import { User } from '../domain/user';
import {
  ConcurrentUpdateError,
  InvalidCredentialsError,
  InvalidRefreshTokenError,
  RefreshTokenReusedError,
  SessionNotFoundError,
  UserAlreadyExistsError,
  UserNotFoundError,
} from './errors';
import type { PasswordHasher, RefreshSessionStore, TokenHasher, UserRepository } from './ports';
import { RefreshToken } from './refresh-token';
import type { SessionPolicy, SessionTokens, TokenPair } from './session-tokens';

const MAX_UPDATE_ATTEMPTS = 10;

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
    await this.users.add(user);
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
    private readonly sessionTokens: SessionTokens,
    private readonly clock: Clock,
  ) {}

  async execute(input: LoginInput): Promise<TokenPair> {
    const email = parseEmail(input.email);
    const user = email === null ? null : await this.users.findByEmail(email);
    if (user === null) {
      // Same hashing cost as a wrong password, so response times do not reveal which emails exist.
      await this.hasher.verify(await this.timingEqualizer(), input.password);
      throw new InvalidCredentialsError();
    }
    if (user.isLockedAt(this.clock.now())) {
      throw new InvalidCredentialsError();
    }

    if (!(await this.hasher.verify(user.passwordHash, input.password))) {
      await updateWithRetry(this.users, user, (current) => {
        current.recordFailedLogin(this.clock.now());
      });
      throw new InvalidCredentialsError();
    }

    const loggedIn = user.hasLoginHistoryToClear()
      ? await updateWithRetry(this.users, user, (current) => {
          if (current.isLockedAt(this.clock.now())) {
            throw new InvalidCredentialsError();
          }
          current.recordSuccessfulLogin();
        })
      : user;
    return this.sessionTokens.start(loggedIn, { userAgent: input.userAgent ?? null });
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
      await this.sessions.revoke(session.familyId);
      throw new RefreshTokenReusedError('The refresh token was already used; session revoked.');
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
      await this.sessions.revoke(session.familyId);
      throw new RefreshTokenReusedError('The refresh token was already used; session revoked.');
    }
    return this.sessionTokens.pair(user, refresh.token, next, now);
  }
}

export class Logout {
  constructor(private readonly sessions: RefreshSessionStore) {}

  async execute(input: RefreshSessionInput): Promise<void> {
    const parsed = RefreshToken.parse(input.refreshToken);
    if (parsed !== null) {
      await this.sessions.revoke(parsed.familyId);
    }
  }
}

export class LogoutAll {
  constructor(private readonly sessions: RefreshSessionStore) {}

  async execute(input: { userId: string }): Promise<void> {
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
  constructor(private readonly sessions: RefreshSessionStore) {}

  /** @throws SessionNotFoundError when the user has no such session, including another user's. */
  async execute(input: { userId: string; sessionId: string }): Promise<void> {
    const owned = (await this.sessions.listForUser(input.userId)).find(
      (session) => session.sessionId === input.sessionId,
    );
    if (owned === undefined) {
      throw new SessionNotFoundError();
    }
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
      await this.users.add(admin);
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

async function updateWithRetry(
  users: UserRepository,
  loaded: User,
  change: (user: User) => void,
): Promise<User> {
  let user: User | null = loaded;
  for (let attempt = 1; ; attempt += 1) {
    if (user === null) {
      throw new InvalidCredentialsError();
    }
    change(user);
    try {
      await users.update(user);
      return user;
    } catch (error) {
      if (!(error instanceof ConcurrentUpdateError) || attempt >= MAX_UPDATE_ATTEMPTS) {
        throw error;
      }
    }
    user = await users.findById(loaded.id);
  }
}
