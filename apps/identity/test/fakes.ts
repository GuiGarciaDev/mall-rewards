import type { Outgoing } from '@mall/contracts';
import { UserAlreadyExistsError } from '../src/application/errors';
import type {
  AccessTokenIssuer,
  EventOutbox,
  AccessTokenSubject,
  IssuedAccessToken,
  LoginAttemptStore,
  PasswordHasher,
  RefreshSessionStore,
  SecretGenerator,
  TokenHasher,
  UserRepository,
} from '../src/application/ports';
import type { Email } from '../src/domain/email';
import { LoginThrottle, type LoginThrottleProps } from '../src/domain/login-throttle';
import { RefreshSession, type RefreshSessionProps } from '../src/domain/refresh-session';
import { User, type UserProps } from '../src/domain/user';

/** Records the events in the order they were added, each with its contract type. */
export class InMemoryEventOutbox implements EventOutbox {
  readonly events: { type: string; payload: unknown }[] = [];

  add(events: readonly Outgoing[]): Promise<void> {
    this.events.push(
      ...events.map((event) => ({
        type: event.contract.type,
        payload: event.contract.payload.parse(event.payload),
      })),
    );
    return Promise.resolve();
  }
}

export class InMemoryUserRepository implements UserRepository {
  private readonly rows = new Map<string, UserProps>();

  constructor(private readonly outbox: InMemoryEventOutbox = new InMemoryEventOutbox()) {}

  add(user: User, events: readonly Outgoing[]): Promise<void> {
    const props = user.toProps();
    for (const row of this.rows.values()) {
      const sameCpf = props.cpf !== null && row.cpf !== null && row.cpf.equals(props.cpf);
      if (row.id === props.id || row.email.equals(props.email) || sameCpf) {
        return Promise.reject(new UserAlreadyExistsError());
      }
    }
    this.rows.set(props.id, props);
    return this.outbox.add(events);
  }

  findById(id: string): Promise<User | null> {
    const row = this.rows.get(id);
    return Promise.resolve(row === undefined ? null : User.restore(row));
  }

  findByEmail(email: Email): Promise<User | null> {
    const row = [...this.rows.values()].find((candidate) => candidate.email.equals(email));
    return Promise.resolve(row === undefined ? null : User.restore(row));
  }
}

export class InMemoryLoginAttemptStore implements LoginAttemptStore {
  private readonly states = new Map<string, LoginThrottleProps>();

  find(key: string): Promise<LoginThrottle | null> {
    const props = this.states.get(key);
    return Promise.resolve(props === undefined ? null : LoginThrottle.restore(props));
  }

  replace(key: string, expected: LoginThrottle | null, next: LoginThrottle): Promise<boolean> {
    const stored = this.states.get(key);
    const unchanged =
      expected === null
        ? stored === undefined
        : stored?.failures === expected.failures &&
          stored.nextAttemptAt.getTime() === expected.nextAttemptAt.getTime();
    if (unchanged) {
      this.states.set(key, next.toProps());
    }
    return Promise.resolve(unchanged);
  }

  clear(key: string): Promise<void> {
    this.states.delete(key);
    return Promise.resolve();
  }
}

export class InMemoryRefreshSessionStore implements RefreshSessionStore {
  private readonly sessions = new Map<string, RefreshSessionProps>();

  create(session: RefreshSession): Promise<void> {
    this.sessions.set(session.familyId, session.toProps());
    return Promise.resolve();
  }

  find(familyId: string): Promise<RefreshSession | null> {
    const props = this.sessions.get(familyId);
    return Promise.resolve(props === undefined ? null : RefreshSession.restore(props));
  }

  listForUser(userId: string): Promise<RefreshSession[]> {
    return Promise.resolve(
      [...this.sessions.values()]
        .filter((props) => props.userId === userId)
        .map((props) => RefreshSession.restore(props)),
    );
  }

  replace(current: RefreshSession, next: RefreshSession): Promise<boolean> {
    const stored = this.sessions.get(current.familyId);
    if (stored?.tokenHash !== current.tokenHash) {
      return Promise.resolve(false);
    }
    this.sessions.set(next.familyId, next.toProps());
    return Promise.resolve(true);
  }

  revoke(familyId: string): Promise<void> {
    this.sessions.delete(familyId);
    return Promise.resolve();
  }

  revokeEverySession(): Promise<number> {
    const count = this.sessions.size;
    this.sessions.clear();
    return Promise.resolve(count);
  }

  revokeAllForUser(userId: string): Promise<void> {
    for (const [familyId, props] of this.sessions) {
      if (props.userId === userId) {
        this.sessions.delete(familyId);
      }
    }
    return Promise.resolve();
  }
}

export class FakePasswordHasher implements PasswordHasher {
  verifications = 0;

  hash(password: string): Promise<string> {
    return Promise.resolve(`fake-hash(${Array.from(password).reverse().join('')})`);
  }

  async verify(hash: string, password: string): Promise<boolean> {
    this.verifications += 1;
    return hash === (await this.hash(password));
  }
}

export const ACCESS_TOKEN_TTL_MS = 15 * 60 * 1000;

export class FakeAccessTokenIssuer implements AccessTokenIssuer {
  issue(subject: AccessTokenSubject, issuedAt: Date): Promise<IssuedAccessToken> {
    return Promise.resolve({
      token: `access:${subject.userId}:${subject.role}:${subject.sessionId}:${issuedAt.toISOString()}`,
      expiresAt: new Date(issuedAt.getTime() + ACCESS_TOKEN_TTL_MS),
    });
  }
}

export class FakeTokenHasher implements TokenHasher {
  hash(token: string): string {
    return `digest(${token.length.toString()}:${Array.from(token).reverse().join('')})`;
  }
}

export class SequentialSecretGenerator implements SecretGenerator {
  private sequence = 0;

  generate(): string {
    this.sequence += 1;
    return `secret${this.sequence.toString().padStart(26, '0')}`;
  }
}
