import type { Clock } from '@mall/kernel';
import { type EventOutboxWriter, PostgresInbox } from '@mall/messaging';
import type {
  Ledger,
  PostingResult,
  PostOptions,
  StatementQuery,
  WalletBalance,
} from '../../application/ports';
import {
  type LedgerEntry,
  LedgerEntryType,
  LedgerOrigin,
  type Posting,
} from '../../domain/ledger-entry';
import { UNIQUE_CONSTRAINT_VIOLATION } from './create-prisma-client';
import {
  Prisma,
  type LedgerEntry as LedgerEntryRow,
  type PrismaClient,
  type Wallet as WalletRow,
} from './generated/client';

type Transaction = Prisma.TransactionClient;

// A second attempt sees the entry a simultaneous post of the same origin committed first.
const ATTEMPTS = 2;

/** ADR 0018: the balance and the ledger, changed together in one transaction. */
export class PrismaLedger implements Ledger {
  private readonly inbox: PostgresInbox;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly events: EventOutboxWriter,
    clock: Clock,
  ) {
    this.inbox = new PostgresInbox(prisma, clock);
  }

  async open(customerId: string, now: Date): Promise<void> {
    await openWallet(this.prisma, customerId, now);
  }

  async post(posting: Posting, options: PostOptions): Promise<PostingResult> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.prisma.$transaction((transaction) =>
          this.postIn(transaction, posting, options),
        );
      } catch (error) {
        if (attempt >= ATTEMPTS || !isUniqueViolation(error)) {
          throw error;
        }
      }
    }
  }

  async findWallet(customerId: string): Promise<WalletBalance | null> {
    const row = await this.prisma.wallet.findUnique({ where: { customerId } });
    return row === null ? null : balanceOf(row);
  }

  async findByOrigin(
    type: LedgerEntryType,
    origin: { type: LedgerOrigin; id: string },
  ): Promise<LedgerEntry | null> {
    return findByOriginIn(this.prisma, type, origin);
  }

  async statement(customerId: string, query: StatementQuery): Promise<LedgerEntry[]> {
    const recordedAt = {
      ...(query.from === null ? {} : { gte: query.from }),
      ...(query.to === null ? {} : { lt: query.to }),
    };
    const rows = await this.prisma.ledgerEntry.findMany({
      where: {
        customerId,
        ...(query.beforeSequence === null ? {} : { sequence: { lt: query.beforeSequence } }),
        ...(query.types.length === 0 ? {} : { type: { in: [...query.types] } }),
        ...(query.from === null && query.to === null ? {} : { recordedAt }),
      },
      orderBy: { sequence: 'desc' },
      take: query.limit,
    });
    return rows.map(toEntry);
  }

  private async postIn(
    transaction: Transaction,
    posting: Posting,
    options: PostOptions,
  ): Promise<PostingResult> {
    const processed = options.processed;
    if (
      processed !== undefined &&
      !(await this.inbox.claim(transaction, processed.consumer, processed.messageId))
    ) {
      return { status: 'already-processed' };
    }
    const result = await applyPosting(transaction, posting, options.openWallet);
    await this.events.add(transaction, options.eventsFor?.(result) ?? []);
    return result;
  }
}

async function applyPosting(
  transaction: Transaction,
  posting: Posting,
  openIfMissing: boolean,
): Promise<PostingResult> {
  const existing = await findByOriginIn(transaction, posting.type, posting.origin);
  if (existing !== null) {
    return { status: 'duplicate', entry: existing };
  }
  if (openIfMissing) {
    await openWallet(transaction, posting.customerId, posting.recordedAt);
  }
  // NFR-WA02: one statement that holds the row lock; a concurrent post waits, then sees this one.
  const updated = await transaction.$queryRaw<{ balance: bigint; version: bigint }[]>`
    UPDATE wallets
       SET balance = balance + ${BigInt(posting.points)},
           version = version + 1,
           updated_at = ${posting.recordedAt}
     WHERE customer_id = ${posting.customerId}::uuid
       AND balance + ${BigInt(posting.points)} >= 0
    RETURNING balance, version`;
  const wallet = updated[0];
  if (wallet === undefined) {
    const exists = await transaction.wallet.findUnique({
      where: { customerId: posting.customerId },
      select: { customerId: true },
    });
    return { status: exists === null ? 'no-wallet' : 'insufficient-balance' };
  }
  const row = await transaction.ledgerEntry.create({
    data: {
      id: posting.id,
      customerId: posting.customerId,
      type: posting.type,
      points: BigInt(posting.points),
      balanceAfter: wallet.balance,
      originType: posting.origin.type,
      originId: posting.origin.id,
      ruleId: posting.rule?.ruleId ?? null,
      multiplierHundredths: posting.rule?.multiplierHundredths ?? null,
      reason: posting.reason,
      actorId: posting.actorId,
      occurredAt: posting.occurredAt,
      recordedAt: posting.recordedAt,
    },
  });
  return {
    status: 'posted',
    entry: toEntry(row),
    wallet: {
      customerId: posting.customerId,
      balance: Number(wallet.balance),
      version: Number(wallet.version),
    },
  };
}

async function openWallet(
  client: Transaction | PrismaClient,
  customerId: string,
  now: Date,
): Promise<void> {
  await client.$executeRaw`
    INSERT INTO wallets (customer_id, balance, version, created_at, updated_at)
    VALUES (${customerId}::uuid, 0, 0, ${now}, ${now})
    ON CONFLICT (customer_id) DO NOTHING`;
}

async function findByOriginIn(
  client: Transaction | PrismaClient,
  type: LedgerEntryType,
  origin: { type: LedgerOrigin; id: string },
): Promise<LedgerEntry | null> {
  const row = await client.ledgerEntry.findUnique({
    where: { type_originType_originId: { type, originType: origin.type, originId: origin.id } },
  });
  return row === null ? null : toEntry(row);
}

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === UNIQUE_CONSTRAINT_VIOLATION
  );
}

function balanceOf(row: WalletRow): WalletBalance {
  return {
    customerId: row.customerId,
    balance: Number(row.balance),
    version: Number(row.version),
  };
}

function toEntry(row: LedgerEntryRow): LedgerEntry {
  return {
    sequence: Number(row.sequence),
    id: row.id,
    customerId: row.customerId,
    type: LedgerEntryType[row.type],
    points: Number(row.points),
    balanceAfter: Number(row.balanceAfter),
    origin: { type: LedgerOrigin[row.originType], id: row.originId },
    rule:
      row.multiplierHundredths === null
        ? null
        : { ruleId: row.ruleId, multiplierHundredths: row.multiplierHundredths },
    reason: row.reason,
    actorId: row.actorId,
    occurredAt: row.occurredAt,
    recordedAt: row.recordedAt,
  };
}
