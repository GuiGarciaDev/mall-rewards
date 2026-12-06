import type { LedgerEntry, LedgerEntryType } from '../domain/ledger-entry';
import { decodeCursor, encodeCursor } from './cursor';
import { WalletNotFoundError } from './errors';
import type { BalanceCache, Ledger, WalletBalance } from './ports';

/** NFR-WA04: the customer's balance, from the cache when it has it. */
export class GetBalance {
  constructor(
    private readonly ledger: Ledger,
    private readonly cache: BalanceCache,
  ) {}

  async execute(input: { customerId: string }): Promise<WalletBalance> {
    const cached = await this.cache.get(input.customerId);
    if (cached !== null) {
      return cached;
    }
    // A customer whose UserRegistered has not arrived yet has an empty wallet, not an error.
    const wallet = (await this.ledger.findWallet(input.customerId)) ?? {
      customerId: input.customerId,
      balance: 0,
      version: 0,
    };
    await this.cache.put(wallet);
    return wallet;
  }
}

/** FR-WA09: an admin reads Postgres, never the cache. */
export class GetWallet {
  constructor(private readonly ledger: Ledger) {}

  async execute(input: { customerId: string }): Promise<WalletBalance> {
    const wallet = await this.ledger.findWallet(input.customerId);
    if (wallet === null) {
      throw new WalletNotFoundError();
    }
    return wallet;
  }
}

export interface StatementPage {
  items: LedgerEntry[];
  nextCursor: string | null;
}

/** FR-WA08 */
export class GetStatement {
  constructor(private readonly ledger: Ledger) {}

  async execute(input: {
    customerId: string;
    /** For an admin: an unknown customer is a 404, not an empty statement. */
    walletMustExist: boolean;
    cursor: string | null;
    types: readonly LedgerEntryType[];
    from: Date | null;
    to: Date | null;
    limit: number;
  }): Promise<StatementPage> {
    const beforeSequence = input.cursor === null ? null : decodeCursor(input.cursor);
    if (input.walletMustExist && (await this.ledger.findWallet(input.customerId)) === null) {
      throw new WalletNotFoundError();
    }
    const entries = await this.ledger.statement(input.customerId, {
      beforeSequence,
      types: input.types,
      from: input.from,
      to: input.to,
      limit: input.limit + 1,
    });
    const items = entries.slice(0, input.limit);
    const last = items.at(-1);
    return {
      items,
      nextCursor:
        entries.length > input.limit && last !== undefined ? encodeCursor(last.sequence) : null,
    };
  }
}
