import { Cpf } from './cpf';
import { Email } from './email';
import { CpfRequiredError, InvalidNameError } from './errors';
import { Role } from './role';
import { User } from './user';

const NOW = new Date('2026-12-01T12:00:00.000Z');

function customer(name = 'Ana Silva'): User {
  return User.registerCustomer({
    id: 'user-1',
    name,
    email: Email.create('ana@example.com'),
    cpf: Cpf.create('52998224725'),
    passwordHash: 'hash',
    now: NOW,
  });
}

describe('User', () => {
  it('FR-ID07: public registration creates a CUSTOMER', () => {
    expect(customer().toProps()).toEqual({
      id: 'user-1',
      name: 'Ana Silva',
      email: Email.create('ana@example.com'),
      cpf: Cpf.create('52998224725'),
      passwordHash: 'hash',
      role: Role.CUSTOMER,
      createdAt: NOW,
    });
  });

  it('FR-ID07: creates an ADMIN without a CPF', () => {
    const admin = User.createAdmin({
      id: 'admin-1',
      name: 'Admin',
      email: Email.create('admin@mall.test'),
      passwordHash: 'hash',
      now: NOW,
    });

    expect(admin.role).toBe(Role.ADMIN);
    expect(admin.cpf).toBeNull();
  });

  it('FR-ID01: a customer requires a CPF', () => {
    expect(() =>
      User.registerCustomer({
        id: 'user-1',
        name: 'Ana',
        email: Email.create('ana@example.com'),
        cpf: null as unknown as Cpf,
        passwordHash: 'hash',
        now: NOW,
      }),
    ).toThrow(CpfRequiredError);
  });

  it('normalizes the spaces of the name', () => {
    expect(customer('  Ana   Maria\tSilva ').name).toBe('Ana Maria Silva');
  });

  it.each([
    ['empty', '   '],
    ['121 characters long', 'a'.repeat(121)],
    ['with a control character', 'Ana\u0000Silva'],
  ])('rejects a name that is %s', (_case, name) => {
    expect(() => customer(name)).toThrow(InvalidNameError);
  });

  it('accepts a name with 120 characters', () => {
    expect(customer('a'.repeat(120)).name).toHaveLength(120);
  });

  it('restores from props without sharing them', () => {
    const props = customer().toProps();
    const restored = User.restore(props);
    props.name = 'changed';

    expect(restored.name).toBe('Ana Silva');
    expect(restored.createdAt).toBe(NOW);
    expect(restored.passwordHash).toBe('hash');
    expect(restored.email.value).toBe('ana@example.com');
    expect(restored.cpf?.value).toBe('52998224725');
    expect(restored.id).toBe('user-1');
  });
});
