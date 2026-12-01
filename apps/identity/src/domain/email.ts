import { InvalidEmailError } from './errors';

const MAX_LENGTH = 254;
const FORMAT = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;

export class Email {
  private constructor(readonly value: string) {}

  static create(raw: string): Email {
    const normalized = raw.trim().toLowerCase();
    if (normalized.length > MAX_LENGTH || !FORMAT.test(normalized)) {
      throw new InvalidEmailError();
    }
    return new Email(normalized);
  }

  equals(other: Email): boolean {
    return this.value === other.value;
  }
}
