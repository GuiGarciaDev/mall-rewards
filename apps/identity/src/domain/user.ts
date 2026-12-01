import type { Cpf } from './cpf';
import type { Email } from './email';
import { CpfRequiredError, InvalidNameError } from './errors';
import { Role } from './role';

export const MAX_FAILED_LOGINS = 5;
export const LOCKOUT_DURATION_MS = 15 * 60 * 1000;
const NAME_MAX_LENGTH = 120;

export interface UserProps {
  id: string;
  name: string;
  email: Email;
  cpf: Cpf | null;
  passwordHash: string;
  role: Role;
  failedLoginAttempts: number;
  lockedUntil: Date | null;
  createdAt: Date;
  version: number;
}

interface NewUser {
  id: string;
  name: string;
  email: Email;
  passwordHash: string;
  now: Date;
}

export class User {
  private constructor(private readonly props: UserProps) {}

  static registerCustomer(input: NewUser & { cpf: Cpf }): User {
    return User.create(input, Role.CUSTOMER, input.cpf);
  }

  static createAdmin(input: NewUser): User {
    return User.create(input, Role.ADMIN, null);
  }

  static restore(props: UserProps): User {
    return new User({ ...props });
  }

  private static create(input: NewUser, role: Role, cpf: Cpf | null): User {
    if (role === Role.CUSTOMER && cpf === null) {
      throw new CpfRequiredError();
    }
    return new User({
      id: input.id,
      name: normalizeName(input.name),
      email: input.email,
      cpf,
      passwordHash: input.passwordHash,
      role,
      failedLoginAttempts: 0,
      lockedUntil: null,
      createdAt: input.now,
      version: 0,
    });
  }

  get id(): string {
    return this.props.id;
  }

  get name(): string {
    return this.props.name;
  }

  get email(): Email {
    return this.props.email;
  }

  get cpf(): Cpf | null {
    return this.props.cpf;
  }

  get passwordHash(): string {
    return this.props.passwordHash;
  }

  get role(): Role {
    return this.props.role;
  }

  get failedLoginAttempts(): number {
    return this.props.failedLoginAttempts;
  }

  get lockedUntil(): Date | null {
    return this.props.lockedUntil;
  }

  get createdAt(): Date {
    return this.props.createdAt;
  }

  get version(): number {
    return this.props.version;
  }

  isLockedAt(now: Date): boolean {
    return this.props.lockedUntil !== null && now.getTime() < this.props.lockedUntil.getTime();
  }

  recordFailedLogin(now: Date): void {
    if (this.isLockedAt(now)) {
      return;
    }
    if (this.props.lockedUntil !== null) {
      this.props.lockedUntil = null;
      this.props.failedLoginAttempts = 0;
    }

    this.props.failedLoginAttempts += 1;
    if (this.props.failedLoginAttempts >= MAX_FAILED_LOGINS) {
      this.props.lockedUntil = new Date(now.getTime() + LOCKOUT_DURATION_MS);
    }
  }

  recordSuccessfulLogin(): void {
    this.props.failedLoginAttempts = 0;
    this.props.lockedUntil = null;
  }

  hasLoginHistoryToClear(): boolean {
    return this.props.failedLoginAttempts > 0 || this.props.lockedUntil !== null;
  }

  toProps(): UserProps {
    return { ...this.props };
  }
}

function normalizeName(raw: string): string {
  const name = raw.trim().replace(/\s+/g, ' ');
  if (name.length === 0 || name.length > NAME_MAX_LENGTH || /\p{Cc}/u.test(name)) {
    throw new InvalidNameError();
  }
  return name;
}
