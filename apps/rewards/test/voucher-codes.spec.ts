import { normalizeVoucherCode } from '../src/domain/voucher';
import { CryptoVoucherCodes } from '../src/infra/crypto-voucher-codes';

function sharedPositions(a: string, b: string): number {
  return Array.from({ length: a.length }, (_unused, position) => a.charAt(position)).filter(
    (symbol, position) => symbol === b.charAt(position),
  ).length;
}

describe('CryptoVoucherCodes', () => {
  it('NFR-RW05: draws valid, distinct codes with every symbol in use', () => {
    const codes = new CryptoVoucherCodes();
    const drawn = Array.from({ length: 10_000 }, () => codes.generate());

    expect(new Set(drawn).size).toBe(drawn.length);
    expect(drawn.every((code) => normalizeVoucherCode(code) === code)).toBe(true);
    expect(new Set(drawn.join('')).size).toBe(32);
  });

  it('NFR-RW05: consecutive codes share no more than chance would', () => {
    const codes = new CryptoVoucherCodes();
    const drawn = Array.from({ length: 2_001 }, () => codes.generate());
    const samePosition = drawn
      .slice(1)
      .reduce((total, code, index) => total + sharedPositions(code, String(drawn[index])), 0);
    // 1 in 32 per symbol by chance: 750 of 24 000; a counter or a clock would share far more.
    expect(samePosition).toBeLessThan(1_000);
  });
});
