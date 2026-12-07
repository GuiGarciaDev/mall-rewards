import { randomInt } from 'node:crypto';
import type { VoucherCodeGenerator } from '../application/ports';
import { voucherCodeFrom } from '../domain/voucher';

/** NFR-RW05: every symbol from the operating system's secure random source. */
export class CryptoVoucherCodes implements VoucherCodeGenerator {
  generate(): string {
    return voucherCodeFrom((max) => randomInt(max));
  }
}
