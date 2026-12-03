import fc from 'fast-check';

// Written apart from the domain's modulo11CheckDigit, with the weights of each position spelled
// out, so a mistake shared by both cannot make the tests agree with the code.
const KEY_WEIGHTS = Array.from({ length: 43 }, (_, index) => 2 + ((42 - index) % 8));
const CNPJ_FIRST_WEIGHTS = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
const CNPJ_SECOND_WEIGHTS = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];

function weightedCheckDigit(digits: string, weights: number[]): number {
  const sum = weights.reduce((total, weight, index) => total + Number(digits[index]) * weight, 0);
  const remainder = sum % 11;
  return remainder === 0 || remainder === 1 ? 0 : 11 - remainder;
}

export function keyRemainder(prefix: string): number {
  return (
    KEY_WEIGHTS.reduce((total, weight, index) => total + Number(prefix[index]) * weight, 0) % 11
  );
}

export function completeCnpj(base12: string): string {
  const first = weightedCheckDigit(base12, CNPJ_FIRST_WEIGHTS);
  const second = weightedCheckDigit(`${base12}${String(first)}`, CNPJ_SECOND_WEIGHTS);
  return `${base12}${String(first)}${String(second)}`;
}

export const STORE_CNPJ = '11222333000181';
export const OTHER_CNPJ = '11444777000161';

export interface KeyFields {
  state: string;
  yymm: string;
  cnpj: string;
  model: string;
  series: string;
  number: string;
  emission: string;
  code: string;
}

export const DEFAULT_KEY_FIELDS: KeyFields = {
  state: '35',
  yymm: '2612',
  cnpj: STORE_CNPJ,
  model: '65',
  series: '001',
  number: '000000123',
  emission: '1',
  code: '12345678',
};

export function withCheckDigit(prefix: string): string {
  return `${prefix}${String(weightedCheckDigit(prefix, KEY_WEIGHTS))}`;
}

export function buildKey(overrides: Partial<KeyFields> = {}): string {
  const fields = { ...DEFAULT_KEY_FIELDS, ...overrides };
  return withCheckDigit(
    [
      fields.state,
      fields.yymm,
      fields.cnpj,
      fields.model,
      fields.series,
      fields.number,
      fields.emission,
      fields.code,
    ].join(''),
  );
}

const STATES = [
  '11', '12', '13', '14', '15', '16', '17', '21', '22', '23', '24', '25', '26', '27', '28', '29',
  '31', '32', '33', '35', '41', '42', '43', '50', '51', '52', '53',
]; // prettier-ignore

export const DIGITS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];

const digits = (length: number) =>
  fc.string({ unit: fc.constantFrom(...DIGITS), minLength: length, maxLength: length });

export const keyFieldsArbitrary: fc.Arbitrary<KeyFields> = fc.record({
  state: fc.constantFrom(...STATES),
  yymm: fc
    .tuple(fc.integer({ min: 0, max: 99 }), fc.integer({ min: 1, max: 12 }))
    .map(([year, month]) => `${String(year).padStart(2, '0')}${String(month).padStart(2, '0')}`),
  cnpj: digits(12)
    .filter((base) => !/^(\d)\1{11}$/.test(base))
    .map(completeCnpj),
  model: fc.constant('65'),
  series: digits(3),
  number: digits(9),
  emission: fc.constantFrom('1', '9'),
  code: digits(8),
});
