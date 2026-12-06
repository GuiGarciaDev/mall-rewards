import fc from 'fast-check';
import {
  accessKeyCheckDigit,
  buildAccessKey,
  cnpjOf,
  isValidAccessKey,
  KeyEmission,
} from './access-key';

const FIELDS = {
  stateCode: 35,
  year: 2026,
  month: 12,
  cnpj: '11222333000181',
  series: 1,
  number: 123,
  emission: KeyEmission.NORMAL,
  randomCode: 12_345_678,
};

describe('access key generator', () => {
  // Expected values computed by the Purchases test helper, a separate implementation.
  it.each([
    [KeyEmission.NORMAL, '35261211222333000181650010000001231123456783'],
    [KeyEmission.OFFLINE_CONTINGENCY, '35261211222333000181650010000001239123456789'],
  ])('FR-FS04: builds the key with emission type %s and its check digit', (emission, key) => {
    expect(buildAccessKey({ ...FIELDS, emission })).toBe(key);
  });

  it('FR-FS04: writes a four-digit year as its last two digits', () => {
    expect(buildAccessKey({ ...FIELDS, year: 26 })).toBe(buildAccessKey(FIELDS));
  });

  it.each([
    ['a CNPJ with 13 digits', { cnpj: '1122233300018' }, 'The CNPJ must have 14 digits'],
    ['a CNPJ with a leading letter', { cnpj: 'x11222333000181' }, 'The CNPJ must have 14 digits'],
    ['a CNPJ with 15 digits', { cnpj: '112223330001810' }, 'The CNPJ must have 14 digits'],
    ['a series over 999', { series: 1_000 }, 'A field does not fit its width in the access key'],
    [
      'a number over 9 digits',
      { number: 1_000_000_000 },
      'A field does not fit its width in the access key',
    ],
  ])('FR-FS04: refuses %s', (_, fields, message) => {
    expect(() => buildAccessKey({ ...FIELDS, ...fields })).toThrow(new RangeError(message));
  });

  it.each([
    // Remainder 0 and remainder 1 both give check digit 0.
    ['0000000000000000000000000000000000000000000', 0],
    ['1000000000000000000000000000000000000000000', 7],
    ['0000000000000000000000000000000000000000005', 1],
  ])('FR-FS04: computes the check digit of %s as %i', (first43, digit) => {
    expect(accessKeyCheckDigit(first43)).toBe(digit);
  });

  it('FR-FS04: every built key is valid and any other last digit is not', () => {
    const fields = fc.record({
      stateCode: fc.integer({ min: 11, max: 53 }),
      year: fc.integer({ min: 0, max: 99 }),
      month: fc.integer({ min: 1, max: 12 }),
      cnpj: fc.string({
        unit: fc.constantFrom('0', '1', '2', '3', '4', '5', '6', '7', '8', '9'),
        minLength: 14,
        maxLength: 14,
      }),
      series: fc.integer({ min: 0, max: 999 }),
      number: fc.integer({ min: 1, max: 999_999_999 }),
      emission: fc.constantFrom(KeyEmission.NORMAL, KeyEmission.OFFLINE_CONTINGENCY),
      randomCode: fc.integer({ min: 0, max: 99_999_999 }),
    });

    fc.assert(
      fc.property(fields, fc.integer({ min: 1, max: 9 }), (built, shift) => {
        const key = buildAccessKey(built);
        const wrong = `${key.slice(0, 43)}${String((Number(key[43]) + shift) % 10)}`;

        expect(key).toMatch(/^\d{44}$/);
        expect(isValidAccessKey(key)).toBe(true);
        expect(isValidAccessKey(wrong)).toBe(false);
        expect(cnpjOf(key)).toBe(built.cnpj);
      }),
    );
  });

  it.each([
    ['an empty key', () => ''],
    ['43 digits', () => '3526121122233300018165001000000123112345678'],
    ['a letter', () => `${'1'.repeat(43)}a`],
    ['text before a valid key', () => `x${buildAccessKey(FIELDS)}`],
    ['a digit after a valid key', () => `${buildAccessKey(FIELDS)}0`],
  ])('FR-FS04: a key that is not 44 digits is not valid (%s)', (_case, key) => {
    expect(isValidAccessKey(key())).toBe(false);
  });
});
