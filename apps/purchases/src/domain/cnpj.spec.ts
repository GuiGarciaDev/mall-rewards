import fc from 'fast-check';
import { completeCnpj, DIGITS } from '../../test/invoice-keys';
import { Cnpj } from './cnpj';
import { InvalidCnpjError } from './errors';

describe('Cnpj', () => {
  it.each([
    ['digits only', '11222333000181'],
    ['the formatted value', '11.222.333/0001-81'],
    ['surrounding spaces', '  11222333000181 '],
  ])('FR-PU01: accepts %s', (_, raw) => {
    expect(Cnpj.create(raw).value).toBe('11222333000181');
  });

  it('FR-PU01: formats the value', () => {
    expect(Cnpj.create('11444777000161').formatted).toBe('11.444.777/0001-61');
  });

  it.each([
    ['a wrong first check digit', '11222333000191'],
    ['a wrong first check digit with a second digit computed from it', '11222333000190'],
    ['text before the formatted value', 'x11.222.333/0001-81'],
    ['text after the formatted value', '11.222.333/0001-81x'],
    ['a wrong second check digit', '11222333000182'],
    ['13 digits', '1122233300018'],
    ['15 digits', '112223330001810'],
    ['all digits equal', '00000000000000'],
    ['a partial format', '11.222.333000181'],
    ['letters', '1122233300018A'],
  ])('FR-PU01: rejects %s', (_, raw) => {
    expect(() => Cnpj.create(raw)).toThrow(InvalidCnpjError);
  });

  it('FR-PU01: compares by value', () => {
    expect(Cnpj.create('11222333000181').equals(Cnpj.create('11.222.333/0001-81'))).toBe(true);
    expect(Cnpj.create('11222333000181').equals(Cnpj.create('11444777000161'))).toBe(false);
  });

  it('FR-PU01: accepts every CNPJ with check digits computed apart and rejects any other second digit', () => {
    const base = fc
      .string({ unit: fc.constantFrom(...DIGITS), minLength: 12, maxLength: 12 })
      .filter((digits) => !/^(\d)\1{11}$/.test(digits));

    fc.assert(
      fc.property(base, fc.integer({ min: 1, max: 9 }), (digits, shift) => {
        const valid = completeCnpj(digits);
        const wrong = `${valid.slice(0, 13)}${String((Number(valid[13]) + shift) % 10)}`;

        expect(Cnpj.create(valid).value).toBe(valid);
        expect(() => Cnpj.create(wrong)).toThrow(InvalidCnpjError);
      }),
      { numRuns: 500 },
    );
  });
});
