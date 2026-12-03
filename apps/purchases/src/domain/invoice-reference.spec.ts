import { buildKey } from '../../test/invoice-keys';
import { InvalidInvoiceKeyError, InvalidQrCodeError } from './errors';
import { InvoiceReference } from './invoice-reference';

const QR_BASE = 'https://www.nfce.fazenda.sp.gov.br/qrcode';
const NORMAL_KEY = buildKey({ yymm: '2612', emission: '1' });
const CONTINGENCY_KEY = buildKey({ yymm: '2612', emission: '9' });
const HASH = '6F3A1B2C4D5E6F708192A3B4C5D6E7F801234567';

function v2Online(key: string): string {
  return `${QR_BASE}?p=${key}|2|1|1|${HASH}`;
}

function v2Offline(key: string, day: string): string {
  return `${QR_BASE}?p=${key}|2|1|${day}|123.45|${'ab'.repeat(28)}|1|${HASH}`;
}

function v3Online(key: string): string {
  return `${QR_BASE}?p=${key}|3|1`;
}

function v3Offline(key: string, day: string): string {
  return `${QR_BASE}?p=${key}|3|1|${day}|123.45|2|52998224725|bGVnaXRpbWF0ZQ+/=`;
}

describe('InvoiceReference', () => {
  it('FR-PU03 FR-PU08b: a bare key carries no issue day, even in contingency', () => {
    const reference = InvoiceReference.parse(CONTINGENCY_KEY);

    expect(reference.key.value).toBe(CONTINGENCY_KEY);
    expect(reference.contingencyIssueDay).toBeNull();
  });

  it('FR-PU03: a bare key keeps the key validation', () => {
    expect(() => InvoiceReference.parse(NORMAL_KEY.slice(0, 43))).toThrow(InvalidInvoiceKeyError);
  });

  it.each([
    ['version 2', v2Online(NORMAL_KEY)],
    ['version 3', v3Online(NORMAL_KEY)],
  ])('FR-PU03: reads the key from the QR code %s of a normal invoice', (_, qrCode) => {
    const reference = InvoiceReference.parse(qrCode);

    expect(reference.key.value).toBe(NORMAL_KEY);
    expect(reference.contingencyIssueDay).toBeNull();
  });

  it.each([
    ['version 2', v2Offline(CONTINGENCY_KEY, '07')],
    ['version 3', v3Offline(CONTINGENCY_KEY, '07')],
  ])('FR-PU08b: reads the issue day from the QR code %s of a contingency invoice', (_, qrCode) => {
    const reference = InvoiceReference.parse(qrCode);

    expect(reference.key.value).toBe(CONTINGENCY_KEY);
    expect(reference.contingencyIssueDay).toEqual({ year: 2026, month: 12, day: 7 });
  });

  it('FR-PU08b: reads the parameter when the separators are percent-encoded', () => {
    const encoded = `${QR_BASE}?p=${CONTINGENCY_KEY}%7C3%7C1%7C31%7C10.00%7C2%7C52998224725%7Csig`;

    expect(InvoiceReference.parse(encoded).contingencyIssueDay).toEqual({
      year: 2026,
      month: 12,
      day: 31,
    });
  });

  it('FR-PU08b: ignores the fourth field of the QR code of a normal invoice', () => {
    expect(InvoiceReference.parse(v2Offline(NORMAL_KEY, '99')).contingencyIssueDay).toBeNull();
  });

  it.each([
    ['day 01', '01', 1],
    ['the last day of a 30-day month', '30', 30],
  ])('FR-PU08b: accepts %s', (_, day, expected) => {
    const key = buildKey({ yymm: '2611', emission: '9' });

    expect(InvoiceReference.parse(v3Offline(key, day)).contingencyIssueDay?.day).toBe(expected);
  });

  it.each([
    ['day 00', '2611', '00'],
    ['day 31 of a 30-day month', '2611', '31'],
    ['day 29 of February in a common year', '2702', '29'],
    ['a one-digit day', '2611', '7'],
    ['a non-numeric day', '2611', 'ab'],
    ['a three-digit day', '2611', '007'],
    ['a day with a leading letter', '2611', 'a07'],
  ])('FR-PU08b: rejects a contingency QR code with %s', (_, yymm, day) => {
    const key = buildKey({ yymm, emission: '9' });

    expect(() => InvoiceReference.parse(v3Offline(key, day))).toThrow(InvalidQrCodeError);
  });

  it('FR-PU08b: accepts day 29 of February in a leap year', () => {
    const key = buildKey({ yymm: '2802', emission: '9' });

    expect(InvoiceReference.parse(v3Offline(key, '29')).contingencyIssueDay).toEqual({
      year: 2028,
      month: 2,
      day: 29,
    });
  });

  it('FR-PU08b: says why a contingency day is refused', () => {
    const key = buildKey({ yymm: '2611', emission: '9' });

    expect(() => InvoiceReference.parse(v3Offline(key, '31'))).toThrow(
      new InvalidQrCodeError('the issue day does not exist in the month of the key'),
    );
  });

  it('FR-PU03: input that starts with digits but is not only digits is read as a QR code', () => {
    expect(() => InvoiceReference.parse(`${NORMAL_KEY} extra`)).toThrow(
      new InvalidQrCodeError('it is neither an access key nor a URL'),
    );
  });

  it('FR-PU08b: rejects a contingency QR code without the issue day', () => {
    expect(() => InvoiceReference.parse(v3Online(CONTINGENCY_KEY))).toThrow(
      new InvalidQrCodeError('the issue day of a contingency invoice is missing'),
    );
  });

  it.each([
    ['text that is not a URL', 'not a qr code', 'it is neither an access key nor a URL'],
    ['a URL without the p parameter', `${QR_BASE}?chNFe=${NORMAL_KEY}`, 'it has no p parameter'],
    ['version 1', `${QR_BASE}?p=${NORMAL_KEY}|1|1`, 'only versions 2 and 3 are supported'],
    ['no version', `${QR_BASE}?p=${NORMAL_KEY}`, 'only versions 2 and 3 are supported'],
  ])('FR-PU03: rejects %s', (_, input, reason) => {
    expect(() => InvoiceReference.parse(input)).toThrow(new InvalidQrCodeError(reason));
  });

  it('FR-PU03: rejects a QR code whose key is invalid', () => {
    expect(() => InvoiceReference.parse(v3Online(NORMAL_KEY.slice(0, 43)))).toThrow(
      InvalidInvoiceKeyError,
    );
  });

  it('FR-PU03: rejects a QR code longer than 1000 characters before parsing it', () => {
    const atLimit = `${v3Online(NORMAL_KEY)}&x=`.padEnd(1_000, 'a');

    expect(InvoiceReference.parse(atLimit).key.value).toBe(NORMAL_KEY);
    expect(() => InvoiceReference.parse(`${atLimit}a`)).toThrow(
      new InvalidQrCodeError('it is too long'),
    );
  });

  it('FR-PU08b: restores a reference as stored', () => {
    const reference = InvoiceReference.parse(v3Offline(CONTINGENCY_KEY, '07'));
    const restored = InvoiceReference.restore(reference.key, reference.contingencyIssueDay);

    expect(restored.key.value).toBe(CONTINGENCY_KEY);
    expect(restored.contingencyIssueDay).toEqual({ year: 2026, month: 12, day: 7 });
  });
});
