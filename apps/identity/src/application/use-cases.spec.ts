import { FixedClock, SequentialIdGenerator } from '@mall/testing';
import {
  FakeAccessTokenIssuer,
  FakePasswordHasher,
  FakeTokenHasher,
  InMemoryEventOutbox,
  InMemoryLoginAttemptStore,
  InMemoryRefreshSessionStore,
  InMemoryUserRepository,
  SequentialSecretGenerator,
} from '../../test/fakes';
import { Email } from '../domain/email';
import { InvalidCpfError, InvalidEmailError, WeakPasswordError } from '../domain/errors';
import { Role } from '../domain/role';
import { delayAfter, MAX_DELAY_MS } from '../domain/login-throttle';
import { User } from '../domain/user';
import {
  InvalidCredentialsError,
  InvalidRefreshTokenError,
  LoginThrottledError,
  RefreshTokenReusedError,
  SessionNotFoundError,
  UserAlreadyExistsError,
  UserNotFoundError,
} from './errors';
import { SessionTokens, type TokenPair } from './session-tokens';
import {
  EnsureAdmin,
  GetMe,
  ListSessions,
  Login,
  Logout,
  LogoutAll,
  RefreshUserSession,
  RegisterCustomer,
  RevokeSession,
} from './use-cases';

const NOW = new Date('2026-12-01T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const SEVEN_DAYS = 7 * DAY;
const THIRTY_DAYS = 30 * DAY;
const PASSWORD = 'correct-horse-1';

const registration = {
  name: 'Ana Silva',
  email: 'ana@example.com',
  cpf: '529.982.247-25',
  password: PASSWORD,
};

function setup() {
  const clock = new FixedClock(NOW);
  const ids = new SequentialIdGenerator();
  const events = new InMemoryEventOutbox();
  const users = new InMemoryUserRepository(events);
  const sessions = new InMemoryRefreshSessionStore();
  const attempts = new InMemoryLoginAttemptStore();
  const hasher = new FakePasswordHasher();
  const tokenHasher = new FakeTokenHasher();
  const policy = { refreshTokenTtlMs: SEVEN_DAYS, maxLifetimeMs: THIRTY_DAYS };
  const sessionTokens = new SessionTokens(
    sessions,
    new FakeAccessTokenIssuer(),
    tokenHasher,
    new SequentialSecretGenerator(),
    ids,
    clock,
    policy,
  );

  return {
    clock,
    events,
    users,
    sessions,
    attempts,
    hasher,
    tokenHasher,
    register: new RegisterCustomer(users, hasher, ids, clock),
    login: new Login(users, hasher, attempts, tokenHasher, sessionTokens, clock),
    refresh: new RefreshUserSession(
      users,
      sessions,
      sessionTokens,
      tokenHasher,
      clock,
      policy,
      events,
    ),
    logout: new Logout(sessions, events, clock),
    logoutAll: new LogoutAll(sessions, events, clock),
    getMe: new GetMe(users),
    listSessions: new ListSessions(sessions, clock),
    revokeSession: new RevokeSession(sessions, events, clock),
    ensureAdmin: new EnsureAdmin(users, hasher, ids, clock),
  };
}

type Harness = ReturnType<typeof setup>;

async function registeredAndLoggedIn(harness: Harness): Promise<{ id: string; pair: TokenPair }> {
  const { id } = await harness.register.execute(registration);
  const pair = await harness.login.execute({ email: registration.email, password: PASSWORD });
  return { id, pair };
}

async function failLogins(harness: Harness, times: number, email = registration.email) {
  for (let attempt = 0; attempt < times; attempt += 1) {
    await expect(harness.login.execute({ email, password: 'wrong-pass-1' })).rejects.toThrow(
      InvalidCredentialsError,
    );
  }
}

/** Fails `times` logins, each one as soon as the delay of the previous one is over. */
async function failLoginsWaiting(harness: Harness, times: number): Promise<void> {
  for (let failures = 1; failures <= times; failures += 1) {
    await failLogins(harness, 1);
    harness.clock.advanceBy(delayAfter(failures));
  }
}

describe('RegisterCustomer', () => {
  it('FR-ID01: registers a customer with normalized email and CPF digits', async () => {
    const harness = setup();

    const { id } = await harness.register.execute({
      ...registration,
      email: ' Ana@Example.com ',
    });

    const stored = await harness.users.findById(id);
    expect(id).toBe('00000000-0000-4000-8000-000000000001');
    expect(stored?.toProps()).toMatchObject({
      name: 'Ana Silva',
      email: Email.create('ana@example.com'),
      role: Role.CUSTOMER,
      createdAt: NOW,
    });
    expect(stored?.cpf?.value).toBe('52998224725');
  });

  it('NFR-ID01: stores the hasher output and never the password', async () => {
    const harness = setup();

    const { id } = await harness.register.execute(registration);

    const stored = await harness.users.findById(id);
    expect(stored?.passwordHash).toBe(await harness.hasher.hash(PASSWORD));
    expect(stored?.passwordHash).not.toContain(PASSWORD);
  });

  it('FR-ID07: public registration always creates a CUSTOMER', async () => {
    const harness = setup();

    const { id } = await harness.register.execute({ ...registration, role: Role.ADMIN } as never);

    await expect(harness.users.findById(id)).resolves.toMatchObject({ role: Role.CUSTOMER });
  });

  it.each([
    ['an invalid email', { email: 'ana' }, InvalidEmailError],
    ['an invalid CPF', { cpf: '529.982.247-26' }, InvalidCpfError],
    ['a weak password', { password: 'abcdefgh' }, WeakPasswordError],
  ])('FR-ID01: rejects %s without storing anything', async (_case, override, error) => {
    const harness = setup();

    await expect(harness.register.execute({ ...registration, ...override })).rejects.toThrow(error);
    await expect(
      harness.users.findById('00000000-0000-4000-8000-000000000001'),
    ).resolves.toBeNull();
  });

  it('FR-ID02: rejects a 7-character password and accepts an 8-character one', async () => {
    const harness = setup();

    await expect(
      harness.register.execute({ ...registration, password: 'abcdef1' }),
    ).rejects.toThrow(WeakPasswordError);
    await expect(
      harness.register.execute({ ...registration, password: 'abcdefg1' }),
    ).resolves.toEqual({ id: expect.any(String) as unknown });
  });

  it('FR-ID01: rejects a duplicate email or CPF', async () => {
    const harness = setup();
    await harness.register.execute(registration);

    await expect(
      harness.register.execute({ ...registration, cpf: '111.444.777-35' }),
    ).rejects.toThrow(UserAlreadyExistsError);
    await expect(
      harness.register.execute({ ...registration, email: 'other@example.com' }),
    ).rejects.toThrow(UserAlreadyExistsError);
  });
});

describe('Login', () => {
  it('FR-ID03 FR-ID14: returns a 15-minute access token of the new session and a 7-day refresh token', async () => {
    const harness = setup();

    const { id, pair } = await registeredAndLoggedIn(harness);

    expect(pair).toEqual({
      accessToken: `access:${id}:CUSTOMER:00000000-0000-4000-8000-000000000003:2026-12-01T12:00:00.000Z`,
      accessTokenExpiresAt: new Date('2026-12-01T12:15:00.000Z'),
      refreshToken: expect.stringMatching(/^[0-9a-f-]{36}\.secret0+1$/) as unknown,
      refreshTokenExpiresAt: new Date('2026-12-08T12:00:00.000Z'),
    });
  });

  it('NFR-ID02 FR-ID14: keeps only the hash of the refresh token in the session, with when and from where', async () => {
    const harness = setup();
    const { id } = await harness.register.execute(registration);

    const pair = await harness.login.execute({
      email: registration.email,
      password: PASSWORD,
      userAgent: 'Phone/1',
    });

    const familyId = pair.refreshToken.split('.')[0] as string;
    const session = await harness.sessions.find(familyId);
    expect(session?.toProps()).toEqual({
      familyId,
      sessionId: sessionIdOf(pair),
      userId: id,
      tokenHash: harness.tokenHasher.hash(pair.refreshToken),
      userAgent: 'Phone/1',
      startedAt: NOW,
      lastUsedAt: NOW,
      expiresAt: pair.refreshTokenExpiresAt,
    });
    expect(sessionIdOf(pair)).not.toBe(familyId);
    expect(session?.tokenHash).not.toContain(pair.refreshToken);
  });

  it('accepts the email in any case', async () => {
    const harness = setup();
    await harness.register.execute(registration);

    await expect(
      harness.login.execute({ email: 'ANA@EXAMPLE.COM', password: PASSWORD }),
    ).resolves.toHaveProperty('accessToken');
  });

  it('NFR-ID04: wrong password, unknown email and malformed email fail with the same error', async () => {
    const harness = setup();
    await harness.register.execute(registration);

    const errors = await Promise.all(
      [
        { email: registration.email, password: 'wrong-pass-1' },
        { email: 'nobody@example.com', password: PASSWORD },
        { email: 'not-an-email', password: PASSWORD },
      ].map((input) => harness.login.execute(input).catch((error: unknown) => error)),
    );

    expect(errors.map((error) => [(error as Error).constructor, (error as Error).message])).toEqual(
      Array.from({ length: 3 }, () => [InvalidCredentialsError, 'Invalid email or password.']),
    );
  });

  it('NFR-ID04: verifies a password even for unknown emails, so timing does not reveal them', async () => {
    const harness = setup();

    await expect(
      harness.login.execute({ email: 'nobody@example.com', password: PASSWORD }),
    ).rejects.toThrow(InvalidCredentialsError);
    await expect(harness.login.execute({ email: 'invalid', password: PASSWORD })).rejects.toThrow(
      InvalidCredentialsError,
    );

    expect(harness.hasher.verifications).toBe(2);
  });

  it('FR-ID11: three wrong passwords in a row cost nothing; a 4th attempt within 1 s is refused unchecked', async () => {
    const harness = setup();
    await harness.register.execute(registration);
    await failLogins(harness, 3);
    const verifications = harness.hasher.verifications;
    harness.clock.advanceBy(999);

    const refused = await harness.login
      .execute({ email: registration.email, password: PASSWORD })
      .catch((error: unknown) => error);

    expect(refused).toBeInstanceOf(LoginThrottledError);
    expect((refused as LoginThrottledError).retryAfterMs).toBe(1);
    expect(harness.hasher.verifications).toBe(verifications);
  });

  it('FR-ID11: never blocks the account: after many failures the right password works once the wait is over', async () => {
    const harness = setup();
    await harness.register.execute(registration);
    await failLoginsWaiting(harness, 12);

    harness.clock.advanceBy(MAX_DELAY_MS);

    await expect(
      harness.login.execute({ email: registration.email, password: PASSWORD }),
    ).resolves.toHaveProperty('accessToken');
  });

  it('FR-ID11: a success clears the failures, so the next three mistakes are free again', async () => {
    const harness = setup();
    await harness.register.execute(registration);
    await failLoginsWaiting(harness, 5);
    harness.clock.advanceBy(MAX_DELAY_MS);
    await harness.login.execute({ email: registration.email, password: PASSWORD });

    await failLogins(harness, 3);

    await expect(
      harness.login.execute({ email: registration.email, password: PASSWORD }),
    ).rejects.toThrow(LoginThrottledError);
  });

  it('FR-ID11: attempts refused during the wait are not counted and do not extend it', async () => {
    const harness = setup();
    await harness.register.execute(registration);
    await failLogins(harness, 3);
    for (let refused = 0; refused < 5; refused += 1) {
      await expect(
        harness.login.execute({ email: registration.email, password: 'wrong-pass-1' }),
      ).rejects.toThrow(LoginThrottledError);
    }

    harness.clock.advanceBy(1_000);

    await expect(
      harness.login.execute({ email: registration.email, password: PASSWORD }),
    ).resolves.toHaveProperty('accessToken');
  });

  it('NFR-ID04 FR-ID11: an unknown or malformed email is delayed exactly like an existing account', async () => {
    const harness = setup();
    await harness.register.execute(registration);
    const waits = [];
    for (const email of [registration.email, 'nobody@example.com', 'not-an-email']) {
      await failLogins(harness, 3, email);
      waits.push(
        await harness.login
          .execute({ email, password: PASSWORD })
          .catch((error: unknown) => (error as LoginThrottledError).retryAfterMs),
      );
    }

    expect(waits).toEqual([1_000, 1_000, 1_000]);
  });

  it('FR-ID11: counts an email however it is written, and each email on its own', async () => {
    const harness = setup();
    await harness.register.execute(registration);
    await harness.register.execute({
      ...registration,
      email: 'bia@example.com',
      cpf: '111.444.777-35',
    });
    await failLogins(harness, 3, ' ANA@Example.com ');

    await expect(
      harness.login.execute({ email: registration.email, password: PASSWORD }),
    ).rejects.toThrow(LoginThrottledError);
    await expect(
      harness.login.execute({ email: 'bia@example.com', password: PASSWORD }),
    ).resolves.toHaveProperty('accessToken');
  });

  it('FR-ID11: counts a malformed email however it is written, apart from other malformed emails', async () => {
    const harness = setup();
    await failLogins(harness, 3, ' Not-An-Email ');

    await expect(
      harness.login.execute({ email: 'not-an-email', password: PASSWORD }),
    ).rejects.toThrow(LoginThrottledError);
    await expect(
      harness.login.execute({ email: 'other-junk', password: PASSWORD }),
    ).rejects.toThrow(InvalidCredentialsError);
  });

  it('FR-ID11: an attempt that loses the race to count reads the state again and honours the wait it finds', async () => {
    const harness = setup();
    await harness.register.execute(registration);
    await failLogins(harness, 3);
    jest.spyOn(harness.attempts, 'find').mockResolvedValueOnce(null);

    await expect(
      harness.login.execute({ email: registration.email, password: PASSWORD }),
    ).rejects.toThrow(LoginThrottledError);
  });

  it('FR-ID11: after losing the race 10 times, asks the caller to wait 1 s instead of checking the password', async () => {
    const harness = setup();
    await harness.register.execute(registration);
    const replace = jest.spyOn(harness.attempts, 'replace').mockResolvedValue(false);

    const refused = await harness.login
      .execute({ email: registration.email, password: PASSWORD })
      .catch((error: unknown) => error);

    expect(refused).toBeInstanceOf(LoginThrottledError);
    expect((refused as LoginThrottledError).retryAfterMs).toBe(1_000);
    expect(replace.mock.calls).toHaveLength(10);
    expect(harness.hasher.verifications).toBe(0);
  });

  it('describes the wait in the error message', () => {
    expect(new LoginThrottledError(1_000).message).toBe(
      'Too many failed sign-in attempts. Wait before trying again.',
    );
  });
});

describe('RefreshUserSession', () => {
  it('FR-ID04: issues a new pair and keeps the family', async () => {
    const harness = setup();
    const { id, pair } = await registeredAndLoggedIn(harness);
    harness.clock.advanceBy(60_000);

    const rotated = await harness.refresh.execute({ refreshToken: pair.refreshToken });

    const familyId = pair.refreshToken.split('.')[0] as string;
    expect(rotated).toEqual({
      accessToken: `access:${id}:CUSTOMER:00000000-0000-4000-8000-000000000003:2026-12-01T12:01:00.000Z`,
      accessTokenExpiresAt: new Date('2026-12-01T12:16:00.000Z'),
      refreshToken: expect.stringMatching(new RegExp(`^${familyId}\\.secret0+2$`)) as unknown,
      refreshTokenExpiresAt: new Date('2026-12-08T12:01:00.000Z'),
    });
    await expect(harness.sessions.find(familyId)).resolves.toMatchObject({
      tokenHash: harness.tokenHasher.hash(rotated.refreshToken),
    });
  });

  it('FR-ID04: the previous refresh token stops working after rotation', async () => {
    const harness = setup();
    const { pair } = await registeredAndLoggedIn(harness);
    await harness.refresh.execute({ refreshToken: pair.refreshToken });

    await expect(harness.refresh.execute({ refreshToken: pair.refreshToken })).rejects.toThrow(
      RefreshTokenReusedError,
    );
  });

  it('FR-ID05: reusing an old token revokes the family, including the newest token', async () => {
    const harness = setup();
    const { pair } = await registeredAndLoggedIn(harness);
    const rotated = await harness.refresh.execute({ refreshToken: pair.refreshToken });

    await expect(harness.refresh.execute({ refreshToken: pair.refreshToken })).rejects.toThrow(
      RefreshTokenReusedError,
    );

    await expect(harness.refresh.execute({ refreshToken: rotated.refreshToken })).rejects.toThrow(
      InvalidRefreshTokenError,
    );
    await expect(
      harness.sessions.find(pair.refreshToken.split('.')[0] as string),
    ).resolves.toBeNull();
  });

  it('FR-ID05: reuse revokes only that family, not the other sessions of the user', async () => {
    const harness = setup();
    const { pair: first } = await registeredAndLoggedIn(harness);
    const second = await harness.login.execute({ email: registration.email, password: PASSWORD });
    await harness.refresh.execute({ refreshToken: first.refreshToken });

    await expect(harness.refresh.execute({ refreshToken: first.refreshToken })).rejects.toThrow(
      RefreshTokenReusedError,
    );

    await expect(
      harness.refresh.execute({ refreshToken: second.refreshToken }),
    ).resolves.toHaveProperty('accessToken');
  });

  it('FR-ID05: losing the rotation race counts as reuse and revokes the family', async () => {
    const harness = setup();
    const { pair } = await registeredAndLoggedIn(harness);
    jest.spyOn(harness.sessions, 'replace').mockResolvedValueOnce(false);

    await expect(harness.refresh.execute({ refreshToken: pair.refreshToken })).rejects.toThrow(
      RefreshTokenReusedError,
    );
    await expect(
      harness.sessions.find(pair.refreshToken.split('.')[0] as string),
    ).resolves.toBeNull();
  });

  it('FR-ID03: accepts the refresh token 1 ms before 7 days and rejects it at 7 days', async () => {
    const harness = setup();
    const { pair } = await registeredAndLoggedIn(harness);
    const second = await harness.login.execute({ email: registration.email, password: PASSWORD });

    harness.clock.advanceBy(SEVEN_DAYS - 1);
    await expect(
      harness.refresh.execute({ refreshToken: pair.refreshToken }),
    ).resolves.toHaveProperty('accessToken');

    harness.clock.advanceBy(1);
    await expect(harness.refresh.execute({ refreshToken: second.refreshToken })).rejects.toThrow(
      InvalidRefreshTokenError,
    );
    await expect(
      harness.sessions.find(second.refreshToken.split('.')[0] as string),
    ).resolves.toBeNull();
  });

  it.each([
    ['malformed', 'not-a-token'],
    ['for an unknown family', `00000000-0000-4000-8000-0000000000ff.${'a'.repeat(32)}`],
  ])('rejects a refresh token that is %s', async (_case, refreshToken) => {
    const harness = setup();
    await registeredAndLoggedIn(harness);

    const error = await harness.refresh
      .execute({ refreshToken })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidRefreshTokenError);
    expect(error).not.toBeInstanceOf(RefreshTokenReusedError);
  });

  it('revokes the session when its user no longer exists', async () => {
    const harness = setup();
    const { pair } = await registeredAndLoggedIn(harness);
    jest.spyOn(harness.users, 'findById').mockResolvedValueOnce(null);

    await expect(harness.refresh.execute({ refreshToken: pair.refreshToken })).rejects.toThrow(
      InvalidRefreshTokenError,
    );
    await expect(
      harness.sessions.find(pair.refreshToken.split('.')[0] as string),
    ).resolves.toBeNull();
  });

  it('describes reuse in the error message', async () => {
    const harness = setup();
    const { pair } = await registeredAndLoggedIn(harness);
    await harness.refresh.execute({ refreshToken: pair.refreshToken });

    await expect(harness.refresh.execute({ refreshToken: pair.refreshToken })).rejects.toThrow(
      'The refresh token was already used; session revoked.',
    );
  });
});

describe('Logout', () => {
  it('FR-ID06: revokes the current session only', async () => {
    const harness = setup();
    const { pair: first } = await registeredAndLoggedIn(harness);
    const second = await harness.login.execute({ email: registration.email, password: PASSWORD });

    await harness.logout.execute({ refreshToken: first.refreshToken });

    await expect(harness.refresh.execute({ refreshToken: first.refreshToken })).rejects.toThrow(
      InvalidRefreshTokenError,
    );
    await expect(
      harness.refresh.execute({ refreshToken: second.refreshToken }),
    ).resolves.toHaveProperty('accessToken');
  });

  it('FR-ID06: ignores a malformed token', async () => {
    const harness = setup();
    const { pair } = await registeredAndLoggedIn(harness);

    await expect(harness.logout.execute({ refreshToken: 'garbage' })).resolves.toBeUndefined();
    await expect(
      harness.refresh.execute({ refreshToken: pair.refreshToken }),
    ).resolves.toHaveProperty('accessToken');
  });
});

describe('LogoutAll', () => {
  it('FR-ID06: revokes every session of the user and no session of other users', async () => {
    const harness = setup();
    const { id, pair: first } = await registeredAndLoggedIn(harness);
    const second = await harness.login.execute({ email: registration.email, password: PASSWORD });
    await harness.register.execute({
      ...registration,
      email: 'bia@example.com',
      cpf: '111.444.777-35',
    });
    const other = await harness.login.execute({ email: 'bia@example.com', password: PASSWORD });

    await harness.logoutAll.execute({ userId: id });

    for (const token of [first.refreshToken, second.refreshToken]) {
      await expect(harness.refresh.execute({ refreshToken: token })).rejects.toThrow(
        InvalidRefreshTokenError,
      );
    }
    await expect(
      harness.refresh.execute({ refreshToken: other.refreshToken }),
    ).resolves.toHaveProperty('accessToken');
  });
});

/** The session id an access token of the fake issuer carries. */
function sessionIdOf(pair: TokenPair): string {
  return pair.accessToken.split(':')[3] as string;
}

async function registerBia(harness: Harness): Promise<{ id: string; pair: TokenPair }> {
  const { id } = await harness.register.execute({
    ...registration,
    email: 'bia@example.com',
    cpf: '111.444.777-35',
  });
  const pair = await harness.login.execute({ email: 'bia@example.com', password: PASSWORD });
  return { id, pair };
}

describe('session lifetime', () => {
  it('NFR-ID07: a session refreshed every 6 days still refreshes 1 ms before 30 days, with only that 1 ms left', async () => {
    const harness = setup();
    let { pair } = await registeredAndLoggedIn(harness);
    for (const day of [6, 12, 18, 24]) {
      harness.clock.set(new Date(NOW.getTime() + day * DAY));
      pair = await harness.refresh.execute({ refreshToken: pair.refreshToken });
    }
    harness.clock.set(new Date(NOW.getTime() + THIRTY_DAYS - 1));

    const last = await harness.refresh.execute({ refreshToken: pair.refreshToken });

    expect(last.refreshTokenExpiresAt).toEqual(new Date(NOW.getTime() + THIRTY_DAYS));
  });

  it('NFR-ID07: at exactly 30 days the refresh fails and the session is gone, though its last token was 6 days old', async () => {
    const harness = setup();
    let { pair } = await registeredAndLoggedIn(harness);
    for (const day of [6, 12, 18, 24]) {
      harness.clock.set(new Date(NOW.getTime() + day * DAY));
      pair = await harness.refresh.execute({ refreshToken: pair.refreshToken });
    }
    harness.clock.set(new Date(NOW.getTime() + THIRTY_DAYS));

    await expect(harness.refresh.execute({ refreshToken: pair.refreshToken })).rejects.toThrow(
      InvalidRefreshTokenError,
    );
    await expect(
      harness.sessions.find(pair.refreshToken.split('.')[0] as string),
    ).resolves.toBeNull();
  });

  it('NFR-ID07: the refresh token TTL is the smaller of 7 days and the time left in the session', async () => {
    const harness = setup();
    const { pair } = await registeredAndLoggedIn(harness);
    harness.clock.set(new Date(NOW.getTime() + 5 * DAY));
    const early = await harness.refresh.execute({ refreshToken: pair.refreshToken });
    harness.clock.set(new Date(NOW.getTime() + 11 * DAY));
    const middle = await harness.refresh.execute({ refreshToken: early.refreshToken });
    harness.clock.set(new Date(NOW.getTime() + 17 * DAY));
    const later = await harness.refresh.execute({ refreshToken: middle.refreshToken });
    harness.clock.set(new Date(NOW.getTime() + 23 * DAY + 1));

    const late = await harness.refresh.execute({ refreshToken: later.refreshToken });

    expect(early.refreshTokenExpiresAt).toEqual(new Date(NOW.getTime() + 12 * DAY));
    expect(late.refreshTokenExpiresAt).toEqual(new Date(NOW.getTime() + THIRTY_DAYS));
  });
});

describe('ListSessions', () => {
  it("FR-ID14: lists the user's sessions, most recently used first, flagging the current one", async () => {
    const harness = setup();
    const { id } = await harness.register.execute(registration);
    const phone = await harness.login.execute({
      email: registration.email,
      password: PASSWORD,
      userAgent: 'Phone/1',
    });
    harness.clock.advanceBy(60_000);
    const laptop = await harness.login.execute({
      email: registration.email,
      password: PASSWORD,
      userAgent: 'Laptop/2',
    });
    harness.clock.advanceBy(60_000);
    await harness.refresh.execute({ refreshToken: phone.refreshToken });
    harness.clock.advanceBy(60_000);
    const tablet = await harness.login.execute({
      email: registration.email,
      password: PASSWORD,
      userAgent: 'Tablet/3',
    });
    await registerBia(harness);

    const sessions = await harness.listSessions.execute({
      userId: id,
      currentSessionId: sessionIdOf(laptop),
    });

    expect(sessions).toEqual([
      {
        id: sessionIdOf(tablet),
        createdAt: new Date('2026-12-01T12:03:00.000Z'),
        lastUsedAt: new Date('2026-12-01T12:03:00.000Z'),
        userAgent: 'Tablet/3',
        current: false,
      },
      {
        id: sessionIdOf(phone),
        createdAt: NOW,
        lastUsedAt: new Date('2026-12-01T12:02:00.000Z'),
        userAgent: 'Phone/1',
        current: false,
      },
      {
        id: sessionIdOf(laptop),
        createdAt: new Date('2026-12-01T12:01:00.000Z'),
        lastUsedAt: new Date('2026-12-01T12:01:00.000Z'),
        userAgent: 'Laptop/2',
        current: true,
      },
    ]);
  });

  it('FR-ID14: orders sessions used at the same time by id, and flags none for a token without a session', async () => {
    const harness = setup();
    const { id, pair: first } = await registeredAndLoggedIn(harness);
    const second = await harness.login.execute({ email: registration.email, password: PASSWORD });

    const sessions = await harness.listSessions.execute({ userId: id, currentSessionId: null });

    expect(sessions.map((session) => [session.id, session.current])).toEqual(
      [
        [sessionIdOf(first), false],
        [sessionIdOf(second), false],
      ].sort(([a], [b]) => String(a).localeCompare(String(b))),
    );
    expect(sessions.map((session) => session.userAgent)).toEqual([null, null]);
  });

  it('FR-ID14: leaves out a session at the moment it expires, and keeps it 1 ms before', async () => {
    const harness = setup();
    const { id } = await registeredAndLoggedIn(harness);
    harness.clock.set(new Date(NOW.getTime() + SEVEN_DAYS - 1));
    const before = await harness.listSessions.execute({ userId: id, currentSessionId: null });
    harness.clock.advanceBy(1);

    const after = await harness.listSessions.execute({ userId: id, currentSessionId: null });

    expect(before).toHaveLength(1);
    expect(after).toEqual([]);
  });
});

describe('RevokeSession', () => {
  it('FR-ID14: ends one session of the user; the others keep working', async () => {
    const harness = setup();
    const { id, pair: first } = await registeredAndLoggedIn(harness);
    const second = await harness.login.execute({ email: registration.email, password: PASSWORD });

    await harness.revokeSession.execute({ userId: id, sessionId: sessionIdOf(first) });

    await expect(harness.refresh.execute({ refreshToken: first.refreshToken })).rejects.toThrow(
      InvalidRefreshTokenError,
    );
    await expect(
      harness.refresh.execute({ refreshToken: second.refreshToken }),
    ).resolves.toHaveProperty('accessToken');
  });

  it('FR-ID14: a session of another user is not found, and keeps working', async () => {
    const harness = setup();
    const { id: ana } = await registeredAndLoggedIn(harness);
    const { pair: bia } = await registerBia(harness);

    await expect(
      harness.revokeSession.execute({ userId: ana, sessionId: sessionIdOf(bia) }),
    ).rejects.toThrow(SessionNotFoundError);
    await expect(
      harness.refresh.execute({ refreshToken: bia.refreshToken }),
    ).resolves.toHaveProperty('accessToken');
  });

  it('FR-ID14: an unknown session is not found', async () => {
    const harness = setup();
    const { id } = await registeredAndLoggedIn(harness);

    await expect(
      harness.revokeSession.execute({ userId: id, sessionId: 'missing' }),
    ).rejects.toThrow('Session not found.');
  });
});

describe('GetMe', () => {
  it('FR-ID09: returns the profile of the user with the formatted CPF', async () => {
    const harness = setup();
    const { id } = await harness.register.execute(registration);

    await expect(harness.getMe.execute({ userId: id })).resolves.toEqual({
      id,
      name: 'Ana Silva',
      email: 'ana@example.com',
      cpf: '529.982.247-25',
      role: Role.CUSTOMER,
      createdAt: NOW,
    });
  });

  it('FR-ID09: returns a null CPF for an admin', async () => {
    const harness = setup();
    const { id } = await harness.ensureAdmin.execute({
      name: 'Admin',
      email: 'admin@mall.test',
      password: 'admin-pass-1',
    });

    await expect(harness.getMe.execute({ userId: id })).resolves.toMatchObject({
      cpf: null,
      role: Role.ADMIN,
    });
  });

  it('FR-ID09: fails for an unknown user', async () => {
    await expect(setup().getMe.execute({ userId: 'missing' })).rejects.toThrow(UserNotFoundError);
  });
});

describe('EnsureAdmin', () => {
  const admin = { name: 'Mall Admin', email: 'Admin@Mall.test', password: 'admin-pass-1' };

  it('FR-ID07: creates the first admin, who can log in', async () => {
    const harness = setup();

    const result = await harness.ensureAdmin.execute(admin);

    expect(result).toEqual({ id: '00000000-0000-4000-8000-000000000001', created: true });
    await expect(harness.users.findById(result.id)).resolves.toMatchObject({
      role: Role.ADMIN,
      name: 'Mall Admin',
      email: Email.create('admin@mall.test'),
      createdAt: NOW,
    });
    await expect(
      harness.login.execute({ email: 'admin@mall.test', password: admin.password }),
    ).resolves.toMatchObject({ accessToken: expect.stringContaining(':ADMIN:') as unknown });
  });

  it('FR-ID07: is idempotent', async () => {
    const harness = setup();
    const first = await harness.ensureAdmin.execute(admin);

    const second = await harness.ensureAdmin.execute({ ...admin, password: 'other-pass-2' });

    expect(second).toEqual({ id: first.id, created: false });
    await expect(
      harness.login.execute({ email: admin.email, password: admin.password }),
    ).resolves.toHaveProperty('accessToken');
  });

  it('applies the password policy to the admin', async () => {
    await expect(setup().ensureAdmin.execute({ ...admin, password: 'weak' })).rejects.toThrow(
      WeakPasswordError,
    );
  });

  it('returns the winner when another process created the admin concurrently', async () => {
    const harness = setup();
    const winner = User.createAdmin({
      id: 'winner',
      name: 'Admin',
      email: Email.create('admin@mall.test'),
      passwordHash: 'hash',
      now: NOW,
    });
    jest.spyOn(harness.users, 'findByEmail').mockResolvedValueOnce(null);
    jest.spyOn(harness.users, 'add').mockImplementationOnce(async () => {
      await harness.users.add(winner, []);
      throw new UserAlreadyExistsError();
    });

    await expect(harness.ensureAdmin.execute(admin)).resolves.toEqual({
      id: 'winner',
      created: false,
    });
  });

  it('rethrows a conflict that is not on the admin email', async () => {
    const harness = setup();
    jest.spyOn(harness.users, 'add').mockRejectedValueOnce(new UserAlreadyExistsError());

    await expect(harness.ensureAdmin.execute(admin)).rejects.toThrow(UserAlreadyExistsError);
  });

  it('rethrows unexpected errors', async () => {
    const harness = setup();
    jest.spyOn(harness.users, 'add').mockRejectedValueOnce(new Error('database down'));

    await expect(harness.ensureAdmin.execute(admin)).rejects.toThrow('database down');
  });
});

describe('integration events', () => {
  const revokedAt = (offsetMs = 0) => new Date(NOW.getTime() + offsetMs).toISOString();

  it('FR-ID12: a registration publishes UserRegistered with the CPF digits and the role', async () => {
    const harness = setup();

    const { id } = await harness.register.execute(registration);

    expect(harness.events.events).toEqual([
      {
        type: 'UserRegistered',
        payload: { userId: id, role: 'CUSTOMER', cpf: '52998224725', registeredAt: revokedAt() },
      },
    ]);
  });

  it('FR-ID12: a registration refused as a conflict publishes nothing', async () => {
    const harness = setup();
    await harness.register.execute(registration);

    await expect(harness.register.execute(registration)).rejects.toThrow(UserAlreadyExistsError);

    expect(harness.events.events).toHaveLength(1);
  });

  it('FR-ID12: the seeded admin is published once, without a CPF', async () => {
    const harness = setup();

    const { id } = await harness.ensureAdmin.execute({
      name: 'Admin',
      email: 'admin@mall.test',
      password: 'admin-pass-1',
    });
    await harness.ensureAdmin.execute({
      name: 'Admin',
      email: 'admin@mall.test',
      password: 'admin-pass-1',
    });

    expect(harness.events.events).toEqual([
      {
        type: 'UserRegistered',
        payload: { userId: id, role: 'ADMIN', cpf: null, registeredAt: revokedAt() },
      },
    ]);
  });

  it('FR-ID15: logout publishes SessionRevoked with the sid of the session', async () => {
    const harness = setup();
    const { id, pair } = await registeredAndLoggedIn(harness);
    harness.clock.advanceBy(5_000);

    await harness.logout.execute({ refreshToken: pair.refreshToken });

    expect(harness.events.events.slice(1)).toEqual([
      {
        type: 'SessionRevoked',
        payload: {
          userId: id,
          sessionId: sessionIdOf(pair),
          reason: 'LOGOUT',
          revokedAt: revokedAt(5_000),
        },
      },
    ]);
  });

  it('FR-ID15: logging out a malformed or already ended session publishes nothing', async () => {
    const harness = setup();
    const { pair } = await registeredAndLoggedIn(harness);
    await harness.logout.execute({ refreshToken: pair.refreshToken });

    await harness.logout.execute({ refreshToken: pair.refreshToken });
    await harness.logout.execute({ refreshToken: 'garbage' });

    expect(harness.events.events.map((event) => event.type)).toEqual([
      'UserRegistered',
      'SessionRevoked',
    ]);
  });

  it('FR-ID15: reuse of a refresh token publishes SessionRevoked for its session', async () => {
    const harness = setup();
    const { id, pair } = await registeredAndLoggedIn(harness);
    await harness.refresh.execute({ refreshToken: pair.refreshToken });

    await expect(harness.refresh.execute({ refreshToken: pair.refreshToken })).rejects.toThrow(
      RefreshTokenReusedError,
    );

    expect(harness.events.events.slice(1)).toEqual([
      {
        type: 'SessionRevoked',
        payload: {
          userId: id,
          sessionId: sessionIdOf(pair),
          reason: 'REFRESH_TOKEN_REUSE',
          revokedAt: revokedAt(),
        },
      },
    ]);
  });

  it('FR-ID15: losing a rotation race is a reuse and publishes SessionRevoked', async () => {
    const harness = setup();
    const { pair } = await registeredAndLoggedIn(harness);
    jest.spyOn(harness.sessions, 'replace').mockResolvedValueOnce(false);

    await expect(harness.refresh.execute({ refreshToken: pair.refreshToken })).rejects.toThrow(
      RefreshTokenReusedError,
    );

    expect(harness.events.events.slice(1)).toMatchObject([
      { type: 'SessionRevoked', payload: { reason: 'REFRESH_TOKEN_REUSE' } },
    ]);
  });

  it('FR-ID15: an expired session is ended without an event, its tokens having expired with it', async () => {
    const harness = setup();
    const { pair } = await registeredAndLoggedIn(harness);
    harness.clock.advanceBy(SEVEN_DAYS);

    await expect(harness.refresh.execute({ refreshToken: pair.refreshToken })).rejects.toThrow(
      InvalidRefreshTokenError,
    );

    expect(harness.events.events.map((event) => event.type)).toEqual(['UserRegistered']);
  });

  it('FR-ID15: ending a session from the sessions API publishes SessionRevoked', async () => {
    const harness = setup();
    const { id, pair } = await registeredAndLoggedIn(harness);

    await harness.revokeSession.execute({ userId: id, sessionId: sessionIdOf(pair) });
    await expect(
      harness.revokeSession.execute({ userId: id, sessionId: sessionIdOf(pair) }),
    ).rejects.toThrow(SessionNotFoundError);

    expect(harness.events.events.slice(1)).toEqual([
      {
        type: 'SessionRevoked',
        payload: {
          userId: id,
          sessionId: sessionIdOf(pair),
          reason: 'REVOKED_BY_USER',
          revokedAt: revokedAt(),
        },
      },
    ]);
  });

  it('FR-ID15: logout from all sessions publishes each session and then AllSessionsRevoked', async () => {
    const harness = setup();
    const { id, pair: first } = await registeredAndLoggedIn(harness);
    const second = await harness.login.execute({ email: registration.email, password: PASSWORD });
    await registerBia(harness);
    harness.clock.advanceBy(1_500);

    await harness.logoutAll.execute({ userId: id });

    const published = harness.events.events.filter((event) => event.type !== 'UserRegistered');
    expect(published.slice(0, 2)).toEqual(
      expect.arrayContaining(
        [first, second].map((pair) => ({
          type: 'SessionRevoked',
          payload: {
            userId: id,
            sessionId: sessionIdOf(pair),
            reason: 'LOGOUT_ALL',
            revokedAt: revokedAt(1_500),
          },
        })),
      ),
    );
    expect(published.slice(2)).toEqual([
      { type: 'AllSessionsRevoked', payload: { userId: id, revokedAt: revokedAt(1_500) } },
    ]);
  });

  it('FR-ID15: a user without sessions still gets AllSessionsRevoked', async () => {
    const harness = setup();
    const { id } = await harness.register.execute(registration);

    await harness.logoutAll.execute({ userId: id });

    expect(harness.events.events.slice(1)).toEqual([
      { type: 'AllSessionsRevoked', payload: { userId: id, revokedAt: revokedAt() } },
    ]);
  });

  it.each([
    ['logout', (harness: Harness, pair: TokenPair) => harness.logout.execute(pair)],
    [
      'the sessions API',
      (harness: Harness, pair: TokenPair, userId: string) =>
        harness.revokeSession.execute({ userId, sessionId: sessionIdOf(pair) }),
    ],
    [
      'logout from all sessions',
      (harness: Harness, _pair: TokenPair, userId: string) => harness.logoutAll.execute({ userId }),
    ],
  ])(
    'FR-ID15: with %s, the event is written before the session ends, so a failed write ends nothing',
    async (_case, revoke) => {
      const harness = setup();
      const { id, pair } = await registeredAndLoggedIn(harness);
      jest.spyOn(harness.events, 'add').mockRejectedValueOnce(new Error('database down'));

      await expect(revoke(harness, pair, id)).rejects.toThrow('database down');

      await expect(
        harness.refresh.execute({ refreshToken: pair.refreshToken }),
      ).resolves.toHaveProperty('accessToken');
    },
  );
});
