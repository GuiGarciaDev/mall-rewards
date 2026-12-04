import type { Outgoing } from '@mall/contracts';
import type { Email } from '../domain/email';
import type { LoginThrottle } from '../domain/login-throttle';
import type { RefreshSession } from '../domain/refresh-session';
import type { Role } from '../domain/role';
import type { User } from '../domain/user';

export interface UserRepository {
  /**
   * Stores the user and its events in one transaction (NFR-G09).
   * @throws UserAlreadyExistsError when the email or the CPF is taken; then neither is stored.
   */
  add(user: User, events: readonly Outgoing[]): Promise<void>;
  findById(id: string): Promise<User | null>;
  findByEmail(email: Email): Promise<User | null>;
}

/** The progressive login delay of each login identifier (FR-ID11). */
export interface LoginAttemptStore {
  find(key: string): Promise<LoginThrottle | null>;
  /**
   * Atomically stores `next` only if the stored state is still `expected` (`null`: nothing
   * stored), so two simultaneous attempts cannot both claim the same slot.
   */
  replace(key: string, expected: LoginThrottle | null, next: LoginThrottle): Promise<boolean>;
  clear(key: string): Promise<void>;
}

export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(hash: string, password: string): Promise<boolean>;
}

export interface RefreshSessionStore {
  create(session: RefreshSession): Promise<void>;
  find(familyId: string): Promise<RefreshSession | null>;
  /** The user's sessions that have not expired, in no particular order. */
  listForUser(userId: string): Promise<RefreshSession[]>;
  /** Atomically swaps the session only if its stored token hash is still `current.tokenHash`. */
  replace(current: RefreshSession, next: RefreshSession): Promise<boolean>;
  revoke(familyId: string): Promise<void>;
  revokeAllForUser(userId: string): Promise<void>;
  /** Ends every session of every user; returns how many sessions were ended. */
  revokeEverySession(): Promise<number>;
}

export interface AccessTokenSubject {
  userId: string;
  role: Role;
  sessionId: string;
}

export interface IssuedAccessToken {
  token: string;
  expiresAt: Date;
}

export interface AccessTokenIssuer {
  issue(subject: AccessTokenSubject, issuedAt: Date): Promise<IssuedAccessToken>;
}

export interface TokenHasher {
  hash(token: string): string;
}

export interface SecretGenerator {
  generate(): string;
}

/**
 * Events about sessions, which live in Redis: no transaction spans both stores, so the use cases
 * write the event before revoking. A failed revocation then leaves an event for a session that
 * still exists, which only denies its access tokens early; the other order could leave a revoked
 * session whose access tokens keep working.
 */
export interface EventOutbox {
  add(events: readonly Outgoing[]): Promise<void>;
}
