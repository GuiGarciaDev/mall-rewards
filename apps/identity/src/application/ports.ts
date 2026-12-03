import type { Email } from '../domain/email';
import type { RefreshSession } from '../domain/refresh-session';
import type { Role } from '../domain/role';
import type { User } from '../domain/user';

export interface UserRepository {
  /** @throws UserAlreadyExistsError when the email or the CPF is taken. */
  add(user: User): Promise<void>;
  findById(id: string): Promise<User | null>;
  findByEmail(email: Email): Promise<User | null>;
  /** @throws ConcurrentUpdateError when the stored version differs from the user's version. */
  update(user: User): Promise<void>;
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
