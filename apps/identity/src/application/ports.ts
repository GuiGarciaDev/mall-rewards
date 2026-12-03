import type { Email } from '../domain/email';
import type { LoginThrottle } from '../domain/login-throttle';
import type { RefreshSession } from '../domain/refresh-session';
import type { Role } from '../domain/role';
import type { User } from '../domain/user';

export interface UserRepository {
  /** @throws UserAlreadyExistsError when the email or the CPF is taken. */
  add(user: User): Promise<void>;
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
