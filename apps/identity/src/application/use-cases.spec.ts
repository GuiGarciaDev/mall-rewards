import { FixedClock, SequentialIdGenerator } from '@mall/testing';
import {
  FakeAccessTokenIssuer,
  FakePasswordHasher,
  FakeTokenHasher,
  InMemoryRefreshSessionStore,
  InMemoryUserRepository,
  SequentialSecretGenerator,
} from '../../test/fakes';
import { Email } from '../domain/email';
import { InvalidCpfError, InvalidEmailError, WeakPasswordError } from '../domain/errors';
import { Role } from '../domain/role';
import { LOCKOUT_DURATION_MS, User } from '../domain/user';
import {
  ConcurrentUpdateError,
  InvalidCredentialsError,
  InvalidRefreshTokenError,
  RefreshTokenReusedError,
  UserAlreadyExistsError,
  UserNotFoundError,
} from './errors';
import { SessionTokens, type TokenPair } from './session-tokens';
import {
  EnsureAdmin,
  GetMe,
  Login,
  Logout,
  LogoutAll,
  RefreshUserSession,
  RegisterCustomer,
} from './use-cases';

const NOW = new Date('2026-12-01T12:00:00.000Z');
const SEVEN_DAYS = 7 * 24 * 60 * 60 * 1000;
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
  const users = new InMemoryUserRepository();
  const sessions = new InMemoryRefreshSessionStore();
  const hasher = new FakePasswordHasher();
  const tokenHasher = new FakeTokenHasher();
  const policy = { refreshTokenTtlMs: SEVEN_DAYS };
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
    users,
    sessions,
    hasher,
    tokenHasher,
    register: new RegisterCustomer(users, hasher, ids, clock),
    login: new Login(users, hasher, sessionTokens, clock),
    refresh: new RefreshUserSession(users, sessions, sessionTokens, tokenHasher, clock, policy),
    logout: new Logout(sessions),
    logoutAll: new LogoutAll(sessions),
    getMe: new GetMe(users),
    ensureAdmin: new EnsureAdmin(users, hasher, ids, clock),
  };
}

type Harness = ReturnType<typeof setup>;

async function registeredAndLoggedIn(harness: Harness): Promise<{ id: string; pair: TokenPair }> {
  const { id } = await harness.register.execute(registration);
  const pair = await harness.login.execute({ email: registration.email, password: PASSWORD });
  return { id, pair };
}

async function failLogins(harness: Harness, times: number): Promise<void> {
  for (let attempt = 0; attempt < times; attempt += 1) {
    await expect(
      harness.login.execute({ email: registration.email, password: 'wrong-pass-1' }),
    ).rejects.toThrow(InvalidCredentialsError);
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
      failedLoginAttempts: 0,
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
  it('FR-ID03: returns a 15-minute access token and a 7-day refresh token', async () => {
    const harness = setup();

    const { id, pair } = await registeredAndLoggedIn(harness);

    expect(pair).toEqual({
      accessToken: `access:${id}:CUSTOMER:2026-12-01T12:00:00.000Z`,
      accessTokenExpiresAt: new Date('2026-12-01T12:15:00.000Z'),
      refreshToken: expect.stringMatching(/^[0-9a-f-]{36}\.secret0+1$/) as unknown,
      refreshTokenExpiresAt: new Date('2026-12-08T12:00:00.000Z'),
    });
  });

  it('NFR-ID02: keeps only the hash of the refresh token in the session', async () => {
    const harness = setup();

    const { id, pair } = await registeredAndLoggedIn(harness);

    const familyId = pair.refreshToken.split('.')[0] as string;
    const session = await harness.sessions.find(familyId);
    expect(session?.toProps()).toEqual({
      familyId,
      userId: id,
      tokenHash: harness.tokenHasher.hash(pair.refreshToken),
      expiresAt: pair.refreshTokenExpiresAt,
    });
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

  it('FR-ID11: the 5th consecutive failure locks the account, even for the right password', async () => {
    const harness = setup();
    await harness.register.execute(registration);

    await failLogins(harness, 4);
    await expect(
      harness.login.execute({ email: registration.email, password: PASSWORD }),
    ).resolves.toHaveProperty('accessToken');

    await failLogins(harness, 5);
    await expect(
      harness.login.execute({ email: registration.email, password: PASSWORD }),
    ).rejects.toThrow(InvalidCredentialsError);
    const user = await harness.users.findByEmail(Email.create(registration.email));
    expect(user?.lockedUntil).toEqual(new Date(NOW.getTime() + LOCKOUT_DURATION_MS));
  });

  it('FR-ID11: does not verify the password while the account is locked', async () => {
    const harness = setup();
    await harness.register.execute(registration);
    await failLogins(harness, 5);
    const verificationsWhenLocked = harness.hasher.verifications;

    await expect(
      harness.login.execute({ email: registration.email, password: PASSWORD }),
    ).rejects.toThrow(InvalidCredentialsError);

    expect(harness.hasher.verifications).toBe(verificationsWhenLocked);
  });

  it('FR-ID11: releases the account 15 minutes later and clears the history', async () => {
    const harness = setup();
    await harness.register.execute(registration);
    await failLogins(harness, 5);

    harness.clock.advanceBy(LOCKOUT_DURATION_MS - 1);
    await expect(
      harness.login.execute({ email: registration.email, password: PASSWORD }),
    ).rejects.toThrow(InvalidCredentialsError);

    harness.clock.advanceBy(1);
    await expect(
      harness.login.execute({ email: registration.email, password: PASSWORD }),
    ).resolves.toHaveProperty('accessToken');
    await expect(
      harness.users.findByEmail(Email.create(registration.email)),
    ).resolves.toMatchObject({ failedLoginAttempts: 0, lockedUntil: null });
  });

  it('a successful login with no failures does not write to the repository', async () => {
    const harness = setup();
    const { id } = await registeredAndLoggedIn(harness);

    await expect(harness.users.findById(id)).resolves.toMatchObject({ version: 0 });
  });

  it('FR-ID11: retries the failure count when another login changed the user meanwhile', async () => {
    const harness = setup();
    await harness.register.execute(registration);
    const stale = (await harness.users.findByEmail(Email.create(registration.email))) as User;
    jest.spyOn(harness.users, 'findByEmail').mockImplementationOnce(async () => {
      await failLogins(harness, 1);
      return stale;
    });

    await expect(
      harness.login.execute({ email: registration.email, password: 'wrong-pass-1' }),
    ).rejects.toThrow(InvalidCredentialsError);

    await expect(harness.users.findById(stale.id)).resolves.toMatchObject({
      failedLoginAttempts: 2,
      version: 2,
    });
  });

  it('FR-ID11: denies a correct password if concurrent failures locked the account', async () => {
    const harness = setup();
    await harness.register.execute(registration);
    await failLogins(harness, 1);
    const stale = (await harness.users.findByEmail(Email.create(registration.email))) as User;
    await failLogins(harness, 4);
    jest.spyOn(harness.users, 'findByEmail').mockResolvedValueOnce(stale);

    await expect(
      harness.login.execute({ email: registration.email, password: PASSWORD }),
    ).rejects.toThrow(InvalidCredentialsError);
  });

  it('gives up when the user disappears during the retry', async () => {
    const harness = setup();
    await harness.register.execute(registration);
    jest.spyOn(harness.users, 'update').mockRejectedValueOnce(new ConcurrentUpdateError('x'));
    jest.spyOn(harness.users, 'findById').mockResolvedValueOnce(null);

    await expect(
      harness.login.execute({ email: registration.email, password: 'wrong-pass-1' }),
    ).rejects.toThrow(InvalidCredentialsError);
  });

  it('stops retrying after 10 concurrent update conflicts', async () => {
    const harness = setup();
    await harness.register.execute(registration);
    const update = jest
      .spyOn(harness.users, 'update')
      .mockRejectedValue(new ConcurrentUpdateError('x'));

    await expect(
      harness.login.execute({ email: registration.email, password: 'wrong-pass-1' }),
    ).rejects.toThrow(ConcurrentUpdateError);
    expect(update.mock.calls).toHaveLength(10);
  });

  it('propagates unexpected repository errors', async () => {
    const harness = setup();
    await harness.register.execute(registration);
    jest.spyOn(harness.users, 'update').mockRejectedValueOnce(new Error('database down'));

    await expect(
      harness.login.execute({ email: registration.email, password: 'wrong-pass-1' }),
    ).rejects.toThrow('database down');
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
      accessToken: `access:${id}:CUSTOMER:2026-12-01T12:01:00.000Z`,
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
      await harness.users.add(winner);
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
