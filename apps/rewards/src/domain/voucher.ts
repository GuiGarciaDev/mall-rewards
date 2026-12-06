import { VoucherAlreadyUsedError, VoucherExpiredError } from './errors';
import type { Redemption } from './redemption';
import type { RewardSnapshot } from './reward';

/** FR-RW09 */
export const VOUCHER_VALIDITY_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

export const VOUCHER_STATUSES = ['ISSUED', 'USED', 'EXPIRED'] as const;
export type VoucherStatus = (typeof VOUCHER_STATUSES)[number];

/**
 * NFR-RW05: Crockford's base 32, without the letters read as digits (I, L, O) or U. Twelve symbols
 * are 60 random bits: guessing a code of someone else is out of reach, and no code tells the next.
 */
export const VOUCHER_CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const VOUCHER_CODE_LENGTH = 12;
const GROUP = 4;

/** NFR-RW05: `random(n)` is a uniform whole number from 0 to n − 1, from a secure source. */
export function voucherCodeFrom(random: (max: number) => number): string {
  let code = '';
  for (let index = 0; index < VOUCHER_CODE_LENGTH; index += 1) {
    code += VOUCHER_CODE_ALPHABET.charAt(random(VOUCHER_CODE_ALPHABET.length));
  }
  return code;
}

/** As a person reads or types it: case, spaces and hyphens do not matter. `null` if not a code. */
export function normalizeVoucherCode(input: string): string | null {
  const code = input.replace(/[\s-]/g, '').toUpperCase();
  if (code.length !== VOUCHER_CODE_LENGTH) {
    return null;
  }
  for (const symbol of code) {
    if (!VOUCHER_CODE_ALPHABET.includes(symbol)) {
      return null;
    }
  }
  return code;
}

/** `ABCD-EFGH-JKMN`, for display. */
export function formatVoucherCode(code: string): string {
  const groups: string[] = [];
  for (let start = 0; start < code.length; start += GROUP) {
    groups.push(code.slice(start, start + GROUP));
  }
  return groups.join('-');
}

export interface VoucherProps {
  id: string;
  code: string;
  redemptionId: string;
  customerId: string;
  reward: RewardSnapshot;
  issuedAt: Date;
  /** Exclusive: from this instant the voucher is expired. */
  expiresAt: Date;
  usedAt: Date | null;
  usedBy: string | null;
}

/** FR-RW06 FR-RW09: issued once per redemption, valid for 30 days, used once. */
export class Voucher {
  private constructor(private props: VoucherProps) {}

  static issue(input: { id: string; code: string; redemption: Redemption; now: Date }): Voucher {
    return new Voucher({
      id: input.id,
      code: input.code,
      redemptionId: input.redemption.id,
      customerId: input.redemption.customerId,
      reward: input.redemption.reward,
      issuedAt: input.now,
      expiresAt: new Date(input.now.getTime() + VOUCHER_VALIDITY_DAYS * DAY_MS),
      usedAt: null,
      usedBy: null,
    });
  }

  static restore(props: VoucherProps): Voucher {
    return new Voucher({ ...props });
  }

  get id(): string {
    return this.props.id;
  }

  get code(): string {
    return this.props.code;
  }

  get customerId(): string {
    return this.props.customerId;
  }

  statusAt(now: Date): VoucherStatus {
    if (this.props.usedAt !== null) {
      return 'USED';
    }
    return now.getTime() < this.props.expiresAt.getTime() ? 'ISSUED' : 'EXPIRED';
  }

  /** FR-RW09 FR-RW11 */
  use(input: { now: Date; actorId: string }): void {
    switch (this.statusAt(input.now)) {
      case 'USED':
        throw new VoucherAlreadyUsedError();
      case 'EXPIRED':
        throw new VoucherExpiredError();
      default:
        this.props = { ...this.props, usedAt: input.now, usedBy: input.actorId };
    }
  }

  toProps(): VoucherProps {
    return { ...this.props };
  }
}
