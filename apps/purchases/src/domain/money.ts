import { InvalidAmountError } from './errors';

const DECIMAL = /^(\d{1,13})(?:\.(\d{1,2}))?$/;

export class Money {
  private constructor(readonly cents: number) {}

  static fromCents(cents: number): Money {
    if (!Number.isSafeInteger(cents) || cents < 0) {
      throw new InvalidAmountError();
    }
    return new Money(cents);
  }

  /** Parses a decimal amount such as `vNF` ("123.4"), digit by digit so no float is involved. */
  static fromDecimal(text: string): Money {
    const match = DECIMAL.exec(text);
    if (match === null) {
      throw new InvalidAmountError();
    }
    const [, units = '', fraction = ''] = match;
    return Money.fromCents(Number(units) * 100 + Number(fraction.padEnd(2, '0')));
  }

  toDecimal(): string {
    const units = Math.trunc(this.cents / 100);
    const fraction = String(this.cents % 100).padStart(2, '0');
    return `${String(units)}.${fraction}`;
  }

  equals(other: Money): boolean {
    return this.cents === other.cents;
  }
}
