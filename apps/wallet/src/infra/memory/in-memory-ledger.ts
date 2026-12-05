import type { Outgoing } from '@mall/contracts';
import type {
  Ledger,
  PostingResult,
  PostOptions,
  StatementQuery,
  WalletBalance,
} from '../../application/ports';
import type {
  LedgerEntry,
  LedgerEntryType,
  LedgerOrigin,
  Posting,
} from '../../domain/ledger-entry';
import { balanceAfter } from '../../domain/points';

/** For the unit tests; it shares the contract suite of the Postgres one. */
export class InMemoryLedger implements Ledger {
  private readonly wallets = new Map<string, WalletBalance>();
  private readonly entries: LedgerEntry[] = [];
  private readonly processed = new Set<string>();
  readonly events: Outgoing[] = [];

  open(customerId: string): Promise<void> {
    if (!this.wallets.has(customerId)) {
      this.wallets.set(customerId, { customerId, balance: 0, version: 0 });
    }
    return Promise.resolve();
  }

  async post(posting: Posting, options: PostOptions): Promise<PostingResult> {
    const key =
      options.processed === undefined
        ? null
        : `${options.processed.consumer}/${options.processed.messageId}`;
    if (key !== null && this.processed.has(key)) {
      return { status: 'already-processed' };
    }
    const result = await this.apply(posting, options);
    const events = options.eventsFor?.(result) ?? [];
    // As the transaction of the Postgres adapter: claimed only once the effect succeeded.
    if (key !== null) {
      this.processed.add(key);
    }
    this.events.push(...events);
    return result;
  }

  findWallet(customerId: string): Promise<WalletBalance | null> {
    const wallet = this.wallets.get(customerId);
    return Promise.resolve(wallet === undefined ? null : { ...wallet });
  }

  findByOrigin(
    type: LedgerEntryType,
    origin: { type: LedgerOrigin; id: string },
  ): Promise<LedgerEntry | null> {
    return Promise.resolve(copyOf(this.originEntry(type, origin)));
  }

  statement(customerId: string, query: StatementQuery): Promise<LedgerEntry[]> {
    const matching = this.entries
      .filter(
        (entry) =>
          entry.customerId === customerId &&
          (query.beforeSequence === null || entry.sequence < query.beforeSequence) &&
          (query.types.length === 0 || query.types.includes(entry.type)) &&
          (query.from === null || entry.recordedAt.getTime() >= query.from.getTime()) &&
          (query.to === null || entry.recordedAt.getTime() < query.to.getTime()),
      )
      .sort((a, b) => b.sequence - a.sequence)
      .slice(0, query.limit);
    return Promise.resolve(matching.map((entry) => ({ ...entry })));
  }

  private apply(posting: Posting, options: PostOptions): Promise<PostingResult> {
    const existing = this.originEntry(posting.type, posting.origin);
    if (existing !== undefined) {
      return Promise.resolve({ status: 'duplicate', entry: { ...existing } });
    }
    if (options.openWallet) {
      void this.open(posting.customerId);
    }
    const wallet = this.wallets.get(posting.customerId);
    if (wallet === undefined) {
      return Promise.resolve({ status: 'no-wallet' });
    }
    if (wallet.balance + posting.points < 0) {
      return Promise.resolve({ status: 'insufficient-balance' });
    }
    const balance = balanceAfter(wallet.balance, posting.points);
    const updated = { customerId: wallet.customerId, balance, version: wallet.version + 1 };
    this.wallets.set(wallet.customerId, updated);
    const entry: LedgerEntry = {
      ...posting,
      sequence: this.entries.length + 1,
      balanceAfter: balance,
    };
    this.entries.push(entry);
    return Promise.resolve({ status: 'posted', entry: { ...entry }, wallet: { ...updated } });
  }

  private originEntry(
    type: LedgerEntryType,
    origin: { type: LedgerOrigin; id: string },
  ): LedgerEntry | undefined {
    return this.entries.find(
      (entry) =>
        entry.type === type && entry.origin.type === origin.type && entry.origin.id === origin.id,
    );
  }
}

function copyOf(entry: LedgerEntry | undefined): LedgerEntry | null {
  return entry === undefined ? null : { ...entry };
}
