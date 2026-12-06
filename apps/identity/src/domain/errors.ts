export abstract class DomainError extends Error {
  abstract readonly code: string;

  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

export class InvalidEmailError extends DomainError {
  readonly code = 'INVALID_EMAIL';

  constructor() {
    super('The email address is invalid.');
  }
}

export class InvalidCpfError extends DomainError {
  readonly code = 'INVALID_CPF';

  constructor() {
    super('The CPF is invalid.');
  }
}

export class InvalidNameError extends DomainError {
  readonly code = 'INVALID_NAME';

  constructor() {
    super('The name must have between 1 and 120 characters.');
  }
}

export class WeakPasswordError extends DomainError {
  readonly code = 'WEAK_PASSWORD';

  constructor(readonly violations: readonly string[]) {
    super(`The password does not meet the policy: ${violations.join(', ')}.`);
  }
}

export class CpfRequiredError extends DomainError {
  readonly code = 'CPF_REQUIRED';

  constructor() {
    super('A customer must have a CPF.');
  }
}
