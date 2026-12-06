import {
  CpfRequiredError,
  type DomainError,
  InvalidCpfError,
  InvalidEmailError,
  InvalidNameError,
  WeakPasswordError,
} from './errors';

describe('domain errors', () => {
  it.each([
    [
      'InvalidEmailError',
      () => new InvalidEmailError(),
      'INVALID_EMAIL',
      'The email address is invalid.',
    ],
    ['InvalidCpfError', () => new InvalidCpfError(), 'INVALID_CPF', 'The CPF is invalid.'],
    [
      'InvalidNameError',
      () => new InvalidNameError(),
      'INVALID_NAME',
      'The name must have between 1 and 120 characters.',
    ],
    [
      'WeakPasswordError',
      () => new WeakPasswordError(['too short', 'no digit']),
      'WEAK_PASSWORD',
      'The password does not meet the policy: too short, no digit.',
    ],
    [
      'CpfRequiredError',
      () => new CpfRequiredError(),
      'CPF_REQUIRED',
      'A customer must have a CPF.',
    ],
  ])(
    'NFR-G20: %s carries a stable code and message',
    (name, build: () => DomainError, code, message) => {
      const error = build();

      expect({ name: error.name, code: error.code, message: error.message }).toEqual({
        name,
        code,
        message,
      });
      expect(error).toBeInstanceOf(Error);
    },
  );

  it('keeps the policy violations for the API to report', () => {
    expect(new WeakPasswordError(['too short']).violations).toEqual(['too short']);
  });
});
