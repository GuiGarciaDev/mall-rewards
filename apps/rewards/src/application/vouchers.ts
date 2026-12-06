import type { Clock } from '@mall/kernel';
import { VoucherAlreadyUsedError } from '../domain/errors';
import { normalizeVoucherCode, type Voucher, type VoucherStatus } from '../domain/voucher';
import { VoucherNotFoundError } from './errors';
import type { Page, VoucherRepository } from './ports';

/** FR-RW10 */
export class ListMyVouchers {
  constructor(
    private readonly vouchers: VoucherRepository,
    private readonly clock: Clock,
  ) {}

  async execute(input: {
    customerId: string;
    status: VoucherStatus | null;
    offset: number;
    limit: number;
  }): Promise<{ page: Page<Voucher>; now: Date }> {
    const now = this.clock.now();
    const page = await this.vouchers.listByCustomer(input.customerId, {
      status: input.status,
      now,
      offset: input.offset,
      limit: input.limit,
    });
    return { page, now };
  }
}

/** FR-RW10: one voucher of the customer; another customer's is not found. */
export class GetMyVoucher {
  constructor(
    private readonly vouchers: VoucherRepository,
    private readonly clock: Clock,
  ) {}

  async execute(input: {
    customerId: string;
    voucherId: string;
  }): Promise<{ voucher: Voucher; now: Date }> {
    const voucher = await this.vouchers.findById(input.voucherId);
    if (voucher?.customerId !== input.customerId) {
      throw new VoucherNotFoundError();
    }
    return { voucher, now: this.clock.now() };
  }
}

/** FR-RW09 FR-RW11: the admin validates a voucher at the counter, once. */
export class UseVoucher {
  constructor(
    private readonly vouchers: VoucherRepository,
    private readonly clock: Clock,
  ) {}

  async execute(input: {
    code: string;
    actorId: string;
  }): Promise<{ voucher: Voucher; now: Date }> {
    const code = normalizeVoucherCode(input.code);
    const voucher = code === null ? null : await this.vouchers.findByCode(code);
    if (voucher === null) {
      throw new VoucherNotFoundError();
    }
    const now = this.clock.now();
    voucher.use({ now, actorId: input.actorId });
    if (!(await this.vouchers.saveUse(voucher))) {
      throw new VoucherAlreadyUsedError();
    }
    return { voucher, now };
  }
}
