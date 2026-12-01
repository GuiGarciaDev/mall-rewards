import { ConcurrentUpdateError, UserAlreadyExistsError } from '../../src/application/errors';
import type { UserRepository } from '../../src/application/ports';
import { Cpf } from '../../src/domain/cpf';
import { Email } from '../../src/domain/email';
import { User } from '../../src/domain/user';

const NOW = new Date('2026-12-01T12:00:00.123Z');

let sequence = 0;
function nextId(): string {
  sequence += 1;
  return `00000000-0000-4000-8000-${sequence.toString(16).padStart(12, '0')}`;
}

export function customer(
  overrides: { email?: string; cpf?: string; name?: string; id?: string } = {},
): User {
  return User.registerCustomer({
    id: overrides.id ?? nextId(),
    name: overrides.name ?? 'Ana Silva',
    email: Email.create(overrides.email ?? 'ana@example.com'),
    cpf: Cpf.create(overrides.cpf ?? '52998224725'),
    passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$c2FsdA$aGFzaA',
    now: NOW,
  });
}

function admin(email: string): User {
  return User.createAdmin({
    id: nextId(),
    name: 'Admin',
    email: Email.create(email),
    passwordHash: 'hash',
    now: NOW,
  });
}

/**
 * Shared by the in-memory fake and the Prisma repository, so the fake used by the unit tests cannot
 * drift from the real behavior.
 */
export function userRepositoryContract(create: () => Promise<UserRepository>): void {
  let repository: UserRepository;

  beforeEach(async () => {
    repository = await create();
  });

  it('stores a user and finds it by id with every field intact', async () => {
    const user = customer();
    await repository.add(user);

    const found = await repository.findById(user.id);

    expect(found?.toProps()).toEqual(user.toProps());
  });

  it('finds a user by email', async () => {
    const user = customer();
    await repository.add(user);

    const found = await repository.findByEmail(Email.create('ANA@example.com'));

    expect(found?.id).toBe(user.id);
  });

  it('returns null for an unknown id or email', async () => {
    await repository.add(customer());

    await expect(repository.findById('00000000-0000-4000-8000-ffffffffffff')).resolves.toBeNull();
    await expect(repository.findByEmail(Email.create('nobody@example.com'))).resolves.toBeNull();
  });

  it('FR-ID01: rejects a second user with the same email', async () => {
    await repository.add(customer({ email: 'ana@example.com', cpf: '52998224725' }));

    await expect(
      repository.add(customer({ email: 'ana@example.com', cpf: '11144477735' })),
    ).rejects.toThrow(UserAlreadyExistsError);
    await expect(repository.findByEmail(Email.create('ana@example.com'))).resolves.toMatchObject({
      cpf: Cpf.create('52998224725'),
    });
  });

  it('FR-ID01: rejects a second user with the same CPF', async () => {
    await repository.add(customer({ email: 'ana@example.com', cpf: '52998224725' }));

    await expect(
      repository.add(customer({ email: 'bia@example.com', cpf: '529.982.247-25' })),
    ).rejects.toThrow(UserAlreadyExistsError);
    await expect(repository.findByEmail(Email.create('bia@example.com'))).resolves.toBeNull();
  });

  it('allows several users without a CPF', async () => {
    const first = admin('admin1@mall.test');
    const second = admin('admin2@mall.test');

    await repository.add(first);
    await repository.add(second);

    await expect(repository.findById(second.id)).resolves.toMatchObject({ cpf: null });
  });

  it('persists the login history and bumps the version on update', async () => {
    const user = customer();
    await repository.add(user);
    const loaded = await repository.findById(user.id);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      loaded?.recordFailedLogin(NOW);
    }

    await repository.update(loaded as User);

    const reloaded = await repository.findById(user.id);
    expect(reloaded?.failedLoginAttempts).toBe(5);
    expect(reloaded?.lockedUntil).toEqual(new Date('2026-12-01T12:15:00.123Z'));
    expect(reloaded?.version).toBe(1);
  });

  it('rejects an update made from a stale version', async () => {
    const user = customer();
    await repository.add(user);
    const first = (await repository.findById(user.id)) as User;
    const second = (await repository.findById(user.id)) as User;
    first.recordFailedLogin(NOW);
    second.recordFailedLogin(NOW);
    await repository.update(first);

    await expect(repository.update(second)).rejects.toThrow(ConcurrentUpdateError);
    await expect(repository.findById(user.id)).resolves.toMatchObject({
      failedLoginAttempts: 1,
      version: 1,
    });
  });

  it('rejects an update of a user that does not exist', async () => {
    await expect(repository.update(customer())).rejects.toThrow(ConcurrentUpdateError);
  });

  it('returns copies: changing a loaded user does not change the stored one', async () => {
    const user = customer();
    await repository.add(user);
    const loaded = (await repository.findById(user.id)) as User;

    loaded.recordFailedLogin(NOW);

    await expect(repository.findById(user.id)).resolves.toMatchObject({ failedLoginAttempts: 0 });
  });
}
