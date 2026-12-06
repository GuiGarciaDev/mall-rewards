import fc from 'fast-check';
import {
  buildKey,
  keyFieldsArbitrary,
  keyRemainder,
  OTHER_CNPJ,
  STORE_CNPJ,
  withCheckDigit,
} from '../../test/invoice-keys';
import { InvalidInvoiceKeyError } from './errors';
import { EmissionType, InvoiceKey } from './invoice-key';

function replaceDigit(key: string, position: number, digit: string): string {
  return `${key.slice(0, position)}${digit}${key.slice(position + 1)}`;
}

describe('InvoiceKey', () => {
  it('FR-PU03: extracts every field of a valid NFC-e key', () => {
    const key = InvoiceKey.parse(
      buildKey({
        state: '33',
        yymm: '2611',
        cnpj: OTHER_CNPJ,
        series: '012',
        number: '000045678',
        emission: '9',
      }),
    );

    expect(key.stateCode).toBe(33);
    expect(key.issueYear).toBe(2026);
    expect(key.issueMonth).toBe(11);
    expect(key.issuerCnpj.value).toBe(OTHER_CNPJ);
    expect(key.series).toBe(12);
    expect(key.number).toBe(45_678);
    expect(key.emissionType).toBe(EmissionType.OFFLINE_CONTINGENCY);
    expect(key.isOfflineContingency).toBe(true);
  });

  it('FR-PU03: a key issued normally is not a contingency key', () => {
    const key = InvoiceKey.parse(buildKey({ emission: '1' }));

    expect(key.emissionType).toBe(EmissionType.NORMAL);
    expect(key.isOfflineContingency).toBe(false);
  });

  it('FR-PU03: accepts the key in the groups of four digits printed on the DANFE', () => {
    const digits = buildKey();
    const grouped = ` ${digits.replace(/(\d{4})(?=\d)/g, '$1 ')} `;

    expect(InvoiceKey.parse(grouped).value).toBe(digits);
  });

  it.each([
    ['43 digits', buildKey().slice(0, 43)],
    ['45 digits', `${buildKey()}0`],
    ['a letter', `${buildKey().slice(0, 43)}A`],
    ['nothing', ''],
  ])('FR-PU03: rejects a key with %s', (_, raw) => {
    expect(() => InvoiceKey.parse(raw)).toThrow(
      new InvalidInvoiceKeyError('it must have 44 digits'),
    );
  });

  it('FR-PU03: rejects a key whose check digit does not match', () => {
    const valid = buildKey();
    const wrong = (Number(valid[43]) + 1) % 10;

    expect(() => InvoiceKey.parse(replaceDigit(valid, 43, String(wrong)))).toThrow(
      new InvalidInvoiceKeyError('the check digit does not match'),
    );
  });

  it.each([
    ['a state code that does not exist', { state: '20' }, 'the state code does not exist'],
    ['month 00', { yymm: '2600' }, 'the issue month does not exist'],
    ['month 13', { yymm: '2613' }, 'the issue month does not exist'],
    ['model 55 (NF-e)', { model: '55' }, 'it is not an NFC-e (model 65)'],
    ['emission type 0', { emission: '0' }, 'the emission type is not valid for an NFC-e'],
    ['emission type 2', { emission: '2' }, 'the emission type is not valid for an NFC-e'],
    ['emission type 8', { emission: '8' }, 'the emission type is not valid for an NFC-e'],
    ['an invalid issuer CNPJ', { cnpj: '11222333000182' }, 'the issuer CNPJ is invalid'],
  ])('FR-PU03: rejects a key with %s even with a matching check digit', (_, fields, reason) => {
    expect(() => InvoiceKey.parse(buildKey(fields))).toThrow(new InvalidInvoiceKeyError(reason));
  });

  it.each([
    ['month 01', { yymm: '2601' }, 1],
    ['month 12', { yymm: '2612' }, 12],
  ])('FR-PU03: accepts %s', (_, fields, month) => {
    expect(InvoiceKey.parse(buildKey(fields)).issueMonth).toBe(month);
  });

  it.each([11, 53])('FR-PU03: accepts the state code %i', (state) => {
    expect(InvoiceKey.parse(buildKey({ state: String(state) })).stateCode).toBe(state);
  });

  it('FR-PU03: compares keys by value', () => {
    const key = InvoiceKey.parse(buildKey());

    expect(key.equals(InvoiceKey.parse(buildKey()))).toBe(true);
    expect(key.equals(InvoiceKey.parse(buildKey({ number: '000000124' })))).toBe(false);
  });

  it('FR-PU03: every generated valid key is accepted with the fields it was built from', () => {
    fc.assert(
      fc.property(keyFieldsArbitrary, (fields) => {
        const key = InvoiceKey.parse(buildKey(fields));

        expect(key.issuerCnpj.value).toBe(fields.cnpj);
        expect(key.number).toBe(Number(fields.number));
        expect(key.emissionType).toBe(Number(fields.emission));
      }),
      { numRuns: 500 },
    );
  });

  it('FR-PU03: any change to a single digit of a key whose check digit is not 0 is rejected', () => {
    const arbitrary = fc
      .tuple(keyFieldsArbitrary, fc.nat(43), fc.integer({ min: 1, max: 9 }))
      .map(([fields, position, shift]) => ({ key: buildKey(fields), position, shift }))
      .filter(({ key }) => !key.endsWith('0'));

    fc.assert(
      fc.property(arbitrary, ({ key, position, shift }) => {
        const changed = replaceDigit(key, position, String((Number(key[position]) + shift) % 10));

        expect(() => InvoiceKey.parse(changed)).toThrow(InvalidInvoiceKeyError);
      }),
      { numRuns: 2_000 },
    );
  });

  // Modulo 11 maps remainders 0 and 1 to the same check digit 0, so a change that moves the
  // remainder between them goes unnoticed by the check digit alone, on any implementation.
  it('FR-PU03: a key with check digit 0 can have a single changed digit the check digit misses', () => {
    const { original, changed } = findUndetectedChange();

    expect(InvoiceKey.parse(original).value).toBe(original);
    expect(InvoiceKey.parse(changed).value).toBe(changed);
    expect(changed).not.toBe(original);
  });
});

function findUndetectedChange(): { original: string; changed: string } {
  const base = buildKey({ cnpj: STORE_CNPJ }).slice(0, 35);
  for (let code = 0; code < 100_000_000; code += 1) {
    const prefix = `${base}${String(code).padStart(8, '0')}`;
    if (keyRemainder(prefix) !== 0) {
      continue;
    }
    const last = Number(prefix[42]);
    // The digit before the check digit has weight 2: lowering it by 5 subtracts 10 ≡ 1 (mod 11)
    // from the sum, so remainder 0 becomes 1 and the check digit stays 0.
    if (last >= 5) {
      const changedPrefix = `${prefix.slice(0, 42)}${String(last - 5)}`;
      return { original: withCheckDigit(prefix), changed: withCheckDigit(changedPrefix) };
    }
  }
  throw new Error('no key with remainder 0 found');
}
