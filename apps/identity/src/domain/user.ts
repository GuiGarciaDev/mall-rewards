import type { Cpf } from './cpf';
import type { Email } from './email';
import { CpfRequiredError, InvalidNameError } from './errors';
import { Role } from './role';

const NAME_MAX_LENGTH = 120;

export interface UserProps {
  id: string;
  name: string;
  email: Email;
  cpf: Cpf | null;
  passwordHash: string;
  role: Role;
  createdAt: Date;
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
      createdAt: input.now,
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

  get createdAt(): Date {
    return this.props.createdAt;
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
