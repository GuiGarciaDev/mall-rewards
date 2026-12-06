import { InvalidCnpjError } from './errors';
import { modulo11CheckDigit } from './modulo-11';

const FORMATTED = /^\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}$/;
const DIGITS_ONLY = /^\d{14}$/;
const ALL_EQUAL = /^(\d)\1{13}$/;

export class Cnpj {
  private constructor(readonly value: string) {}

  static create(raw: string): Cnpj {
    const input = raw.trim();
    const digits = FORMATTED.test(input) ? input.replace(/\D/g, '') : input;
    if (!DIGITS_ONLY.test(digits) || ALL_EQUAL.test(digits) || !hasValidCheckDigits(digits)) {
      throw new InvalidCnpjError();
    }
    return new Cnpj(digits);
  }

  get formatted(): string {
    return this.value.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
  }

  equals(other: Cnpj): boolean {
    return this.value === other.value;
  }
}

function hasValidCheckDigits(digits: string): boolean {
  return (
    modulo11CheckDigit(digits.slice(0, 12)) === Number(digits[12]) &&
    modulo11CheckDigit(digits.slice(0, 13)) === Number(digits[13])
  );
}
