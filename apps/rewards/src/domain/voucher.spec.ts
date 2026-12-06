import { VoucherAlreadyUsedError, VoucherExpiredError } from './errors';
import { Redemption } from './redemption';
import { Reward } from './reward';
import {
  formatVoucherCode,
  normalizeVoucherCode,
  Voucher,
  VOUCHER_CODE_ALPHABET,
  VOUCHER_CODE_LENGTH,
  VOUCHER_VALIDITY_DAYS,
  voucherCodeFrom,
} from './voucher';

const NOW = new Date('2026-12-10T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs);
const CUSTOMER = '00000000-0000-4000-8000-0000000000c1';
const ADMIN = '00000000-0000-4000-8000-0000000000a1';

function aRedemption(): Redemption {
  return Redemption.request({
    id: 'redemption-1',
    customerId: CUSTOMER,
    reward: Reward.create({
      id: 'reward-1',
      title: 'Parking',
      description: '',
      details: { type: 'PARKING', hours: 3 },
      pointsCost: 200,
      stock: 1,
      displayFrom: at(-1),
      displayUntil: null,
      fundedBy: 'MALL',
      createdBy: ADMIN,
      now: NOW,
    }),
    idempotencyKey: 'key',
    now: NOW,
    timeoutMs: 60_000,
  });
}

function issued(): Voucher {
  return Voucher.issue({
    id: 'voucher-1',
    code: 'ABCDEFGHJKMN',
    redemption: aRedemption(),
    now: NOW,
  });
}

describe('Voucher', () => {
  it('FR-RW06 FR-RW09: is issued for the redemption, valid for 30 days', () => {
    expect(VOUCHER_VALIDITY_DAYS).toBe(30);
    expect(issued().toProps()).toEqual({
      id: 'voucher-1',
      code: 'ABCDEFGHJKMN',
      redemptionId: 'redemption-1',
      customerId: CUSTOMER,
      reward: aRedemption().reward,
      issuedAt: NOW,
      expiresAt: at(30 * DAY),
      usedAt: null,
      usedBy: null,
    });
    expect(issued()).toMatchObject({ id: 'voucher-1', code: 'ABCDEFGHJKMN', customerId: CUSTOMER });
  });

  it('FR-RW09: is valid until just before the end of the 30th day, then expired', () => {
    const voucher = issued();
    expect(voucher.statusAt(NOW)).toBe('ISSUED');
    expect(voucher.statusAt(at(30 * DAY - 1))).toBe('ISSUED');
    expect(voucher.statusAt(at(30 * DAY))).toBe('EXPIRED');
  });

  it('FR-RW09 FR-RW11: is used once, by whom and when', () => {
    const voucher = issued();
    voucher.use({ now: at(DAY), actorId: ADMIN });
    expect(voucher.toProps()).toMatchObject({ usedAt: at(DAY), usedBy: ADMIN });
    expect(voucher.statusAt(at(DAY))).toBe('USED');
    expect(voucher.statusAt(at(40 * DAY))).toBe('USED');
  });

  it('FR-RW09: a second use is refused and changes nothing', () => {
    const voucher = issued();
    voucher.use({ now: at(DAY), actorId: ADMIN });
    expect(() => {
      voucher.use({ now: at(2 * DAY), actorId: 'other' });
    }).toThrow(VoucherAlreadyUsedError);
    expect(voucher.toProps()).toMatchObject({ usedAt: at(DAY), usedBy: ADMIN });
  });

  it('FR-RW09: an expired voucher cannot be used, on the instant it expires included', () => {
    expect(() => {
      issued().use({ now: at(30 * DAY), actorId: ADMIN });
    }).toThrow(VoucherExpiredError);
    expect(() => {
      issued().use({ now: at(30 * DAY - 1), actorId: ADMIN });
    }).not.toThrow();
  });
});

function scripted(indices: number[]) {
  const draws: number[] = [];
  const random = (max: number) => {
    draws.push(max);
    return indices[draws.length - 1] ?? 0;
  };
  return { draws, random };
}

describe('voucher codes', () => {
  it('NFR-RW05: the alphabet has 32 distinct symbols and none read as another', () => {
    expect(new Set(VOUCHER_CODE_ALPHABET).size).toBe(32);
    for (const ambiguous of ['I', 'L', 'O', 'U']) {
      expect(VOUCHER_CODE_ALPHABET).not.toContain(ambiguous);
    }
  });

  it('NFR-RW05: each of the 12 symbols comes from its own draw over the whole alphabet', () => {
    const { draws, random } = scripted([0, 31, 1, 30, 10, 18, 2, 3, 4, 5, 6, 7]);
    const code = voucherCodeFrom(random);
    expect(VOUCHER_CODE_LENGTH).toBe(12);
    expect(draws).toEqual(Array.from({ length: 12 }, () => 32));
    expect(code).toBe('0Z1YAJ234567');
  });

  it('NFR-RW05: normalizes what a person types', () => {
    expect(normalizeVoucherCode('abcd-efgh-jkmn')).toBe('ABCDEFGHJKMN');
    expect(normalizeVoucherCode(' ABCD EFGH\tJKMN ')).toBe('ABCDEFGHJKMN');
    expect(normalizeVoucherCode('ABCDEFGHJKMN')).toBe('ABCDEFGHJKMN');
  });

  it('NFR-RW05: anything else is not a code', () => {
    expect(normalizeVoucherCode('ABCDEFGHJKM')).toBeNull();
    expect(normalizeVoucherCode('ABCDEFGHJKMNP')).toBeNull();
    expect(normalizeVoucherCode('ABCDEFGHJKMO')).toBeNull();
    expect(normalizeVoucherCode('ABCDEFGHJKMU')).toBeNull();
    expect(normalizeVoucherCode('ABCDEFGHJKM_')).toBeNull();
    expect(normalizeVoucherCode('')).toBeNull();
  });

  it('formats a code in groups of four', () => {
    expect(formatVoucherCode('ABCDEFGHJKMN')).toBe('ABCD-EFGH-JKMN');
  });
});
