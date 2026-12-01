import { FixedClock } from '@mall/testing';
import { Cpf } from './cpf';
import { Email } from './email';
import { CpfRequiredError, InvalidNameError } from './errors';
import { Role } from './role';
import { LOCKOUT_DURATION_MS, MAX_FAILED_LOGINS, User } from './user';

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

function failLogins(user: User, clock: FixedClock, times: number): void {
  for (let attempt = 0; attempt < times; attempt += 1) {
    user.recordFailedLogin(clock.now());
  }
}

describe('User', () => {
  it('FR-ID07: public registration creates a CUSTOMER with a clean login history', () => {
    expect(customer().toProps()).toEqual({
      id: 'user-1',
      name: 'Ana Silva',
      email: Email.create('ana@example.com'),
      cpf: Cpf.create('52998224725'),
      passwordHash: 'hash',
      role: Role.CUSTOMER,
      failedLoginAttempts: 0,
      lockedUntil: null,
      createdAt: NOW,
      version: 0,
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

  describe('lockout', () => {
    let clock: FixedClock;
    let user: User;

    beforeEach(() => {
      clock = new FixedClock(NOW);
      user = customer();
    });

    it('FR-ID11: stays unlocked after 4 failed logins', () => {
      failLogins(user, clock, MAX_FAILED_LOGINS - 1);

      expect(user.failedLoginAttempts).toBe(4);
      expect(user.isLockedAt(clock.now())).toBe(false);
      expect(user.lockedUntil).toBeNull();
    });

    it('FR-ID11: locks for 15 minutes on the 5th failed login', () => {
      failLogins(user, clock, MAX_FAILED_LOGINS);

      expect(MAX_FAILED_LOGINS).toBe(5);
      expect(LOCKOUT_DURATION_MS).toBe(15 * 60 * 1000);
      expect(user.isLockedAt(clock.now())).toBe(true);
      expect(user.lockedUntil).toEqual(new Date('2026-12-01T12:15:00.000Z'));
    });

    it('FR-ID11: is still locked 1 ms before the 15 minutes end', () => {
      failLogins(user, clock, MAX_FAILED_LOGINS);
      clock.advanceBy(LOCKOUT_DURATION_MS - 1);

      expect(user.isLockedAt(clock.now())).toBe(true);
    });

    it('FR-ID11: is released exactly 15 minutes after locking', () => {
      failLogins(user, clock, MAX_FAILED_LOGINS);
      clock.advanceBy(LOCKOUT_DURATION_MS);

      expect(user.isLockedAt(clock.now())).toBe(false);
    });

    it('FR-ID11: failures while locked neither extend the lock nor count', () => {
      failLogins(user, clock, MAX_FAILED_LOGINS);
      clock.advanceBy(10 * 60 * 1000);
      failLogins(user, clock, 3);

      expect(user.lockedUntil).toEqual(new Date('2026-12-01T12:15:00.000Z'));
      expect(user.failedLoginAttempts).toBe(5);
    });

    it('FR-ID11: after the lock expires, the count starts over', () => {
      failLogins(user, clock, MAX_FAILED_LOGINS);
      clock.advanceBy(LOCKOUT_DURATION_MS);
      user.recordFailedLogin(clock.now());

      expect(user.failedLoginAttempts).toBe(1);
      expect(user.lockedUntil).toBeNull();
      expect(user.isLockedAt(clock.now())).toBe(false);

      failLogins(user, clock, MAX_FAILED_LOGINS - 1);
      expect(user.isLockedAt(clock.now())).toBe(true);
    });

    it('FR-ID11: a successful login clears the failures', () => {
      failLogins(user, clock, MAX_FAILED_LOGINS - 1);
      expect(user.hasLoginHistoryToClear()).toBe(true);

      user.recordSuccessfulLogin();

      expect(user.failedLoginAttempts).toBe(0);
      expect(user.lockedUntil).toBeNull();
      expect(user.hasLoginHistoryToClear()).toBe(false);
      failLogins(user, clock, MAX_FAILED_LOGINS - 1);
      expect(user.isLockedAt(clock.now())).toBe(false);
    });

    it('has login history to clear while only an expired lock remains', () => {
      const restored = User.restore({
        ...customer().toProps(),
        failedLoginAttempts: 0,
        lockedUntil: new Date('2026-12-01T11:00:00.000Z'),
      });

      expect(restored.hasLoginHistoryToClear()).toBe(true);
    });
  });

  it('restores from props without sharing the mutable state', () => {
    const props = { ...customer().toProps(), version: 7 };
    const restored = User.restore(props);
    restored.recordFailedLogin(NOW);

    expect(props.failedLoginAttempts).toBe(0);
    expect(restored.version).toBe(7);
    expect(restored.createdAt).toBe(NOW);
    expect(restored.passwordHash).toBe('hash');
    expect(restored.email.value).toBe('ana@example.com');
    expect(restored.cpf?.value).toBe('52998224725');
    expect(restored.id).toBe('user-1');
  });
});
