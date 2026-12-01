import { WeakPasswordError } from './errors';

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

export type PasswordViolation = 'too short' | 'too long' | 'no letter' | 'no digit';

export const PasswordPolicy = {
  violations(password: string): PasswordViolation[] {
    // Code points, so a character outside the BMP counts once.
    const length = Array.from(password).length;
    const violations: PasswordViolation[] = [];
    if (length < PASSWORD_MIN_LENGTH) {
      violations.push('too short');
    }
    if (length > PASSWORD_MAX_LENGTH) {
      violations.push('too long');
    }
    if (!/\p{L}/u.test(password)) {
      violations.push('no letter');
    }
    if (!/\p{Nd}/u.test(password)) {
      violations.push('no digit');
    }
    return violations;
  },

  assert(password: string): void {
    const violations = PasswordPolicy.violations(password);
    if (violations.length > 0) {
      throw new WeakPasswordError(violations);
    }
  },
};
