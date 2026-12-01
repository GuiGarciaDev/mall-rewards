import { InvalidCpfError } from './errors';

const FORMATTED = /^(\d{3})\.(\d{3})\.(\d{3})-(\d{2})$/;
const DIGITS_ONLY = /^\d{11}$/;
const ALL_EQUAL = /^(\d)\1{10}$/;

export class Cpf {
  private constructor(readonly value: string) {}

  static create(raw: string): Cpf {
    const input = raw.trim();
    const digits = FORMATTED.test(input) ? input.replace(/\D/g, '') : input;
    if (!DIGITS_ONLY.test(digits) || ALL_EQUAL.test(digits) || !hasValidCheckDigits(digits)) {
      throw new InvalidCpfError();
    }
    return new Cpf(digits);
  }

  get formatted(): string {
    return this.value.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4');
  }

  get masked(): string {
    return `***.***.***-${this.value.slice(9)}`;
  }

  equals(other: Cpf): boolean {
    return this.value === other.value;
  }
}

function hasValidCheckDigits(digits: string): boolean {
  const numbers = Array.from(digits, Number);
  return (
    checkDigit(numbers.slice(0, 9)) === numbers[9] &&
    checkDigit(numbers.slice(0, 10)) === numbers[10]
  );
}

function checkDigit(numbers: number[]): number {
  const firstWeight = numbers.length + 1;
  const sum = numbers.reduce((total, digit, index) => total + digit * (firstWeight - index), 0);
  const remainder = (sum * 10) % 11;
  return remainder === 10 ? 0 : remainder;
}
