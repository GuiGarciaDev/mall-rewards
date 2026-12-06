import { InvalidAmountError } from './errors';
import { Money } from './money';

describe('Money', () => {
  it.each([0, 1, 12_345, Number.MAX_SAFE_INTEGER])('NFR-G04: holds %i cents', (cents) => {
    expect(Money.fromCents(cents).cents).toBe(cents);
  });

  it.each([-1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1])(
    'NFR-G04: rejects %d cents',
    (cents) => {
      expect(() => Money.fromCents(cents)).toThrow(InvalidAmountError);
    },
  );

  it.each([
    ['123.45', 12_345],
    ['123.4', 12_340],
    ['123', 12_300],
    ['0.01', 1],
    ['0.10', 10],
    ['0', 0],
    ['9999999999999.99', 999_999_999_999_999],
  ])('NFR-G04: parses the decimal amount %s without floats', (text, cents) => {
    expect(Money.fromDecimal(text).cents).toBe(cents);
  });

  it.each(['', '1.234', '-1.00', '1,50', '.50', '1.', ' 1.00', '1e3', '10000000000000.00'])(
    'NFR-G04: rejects the decimal amount "%s"',
    (text) => {
      expect(() => Money.fromDecimal(text)).toThrow(InvalidAmountError);
    },
  );

  it.each([
    [12_345, '123.45'],
    [5, '0.05'],
    [100, '1.00'],
    [0, '0.00'],
  ])('NFR-G04: writes %i cents as %s', (cents, text) => {
    expect(Money.fromCents(cents).toDecimal()).toBe(text);
  });

  it('NFR-G04: compares by value', () => {
    expect(Money.fromCents(100).equals(Money.fromDecimal('1.00'))).toBe(true);
    expect(Money.fromCents(100).equals(Money.fromCents(101))).toBe(false);
  });
});
