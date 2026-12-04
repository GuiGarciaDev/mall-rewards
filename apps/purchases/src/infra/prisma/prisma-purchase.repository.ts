import { type Outgoing, outgoing, ValidatePurchase } from '@mall/contracts';
import type { Clock } from '@mall/kernel';
import {
  DEAD_LETTER_REASON_HEADER,
  deadLetterQueueOf,
  DEFAULT_EXCHANGE,
  delayQueueOf,
  type EventOutboxWriter,
  type OutboxEntry,
  PostgresInbox,
  PostgresOutbox,
} from '@mall/messaging';
import type {
  ChangeOutcome,
  DailyLimit,
  Page,
  PageRequest,
  ProcessedMessage,
  PurchaseChange,
  PurchaseRepository,
  SubmissionOutcome,
  ValidationFollowUp,
} from '../../application/ports';
import { InvoiceKey } from '../../domain/invoice-key';
import { InvoiceReference } from '../../domain/invoice-reference';
import { Money } from '../../domain/money';
import { Purchase, PurchaseStatus } from '../../domain/purchase';
import { VALIDATION_QUEUE } from '../messaging/topology';
import { UNIQUE_CONSTRAINT_VIOLATION } from './create-prisma-client';
import { Prisma, type PrismaClient, type Purchase as PurchaseRow } from './generated/client';

type Transaction = Prisma.TransactionClient;

export class PrismaPurchaseRepository implements PurchaseRepository {
  private readonly outbox: PostgresOutbox;
  private readonly inbox: PostgresInbox;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly events: EventOutboxWriter,
    clock: Clock,
  ) {
    this.outbox = new PostgresOutbox(clock);
    this.inbox = new PostgresInbox(prisma, clock);
  }

  async submit(
    purchase: Purchase,
    events: readonly Outgoing[],
    limit: DailyLimit,
  ): Promise<SubmissionOutcome> {
    try {
      return await this.prisma.$transaction(async (transaction) => {
        if (!(await claimDailySlot(transaction, purchase.customerId, limit))) {
          return 'limit-reached';
        }
        await transaction.purchase.create({ data: rowOf(purchase) });
        await this.events.add(transaction, events);
        return 'created';
      });
    } catch (error) {
      // NFR-PU03: a simultaneous submission of the key committed first; the slot is given back.
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === UNIQUE_CONSTRAINT_VIOLATION
      ) {
        return 'duplicate';
      }
      throw error;
    }
  }

  async findById(id: string): Promise<Purchase | null> {
    const row = await this.prisma.purchase.findUnique({ where: { id } });
    return row === null ? null : toDomain(row);
  }

  async findByKey(key: InvoiceKey): Promise<Purchase | null> {
    const row = await this.prisma.purchase.findUnique({ where: { invoiceKey: key.value } });
    return row === null ? null : toDomain(row);
  }

  change<T>(
    id: string,
    apply: (purchase: Purchase) => PurchaseChange<T>,
    processed?: ProcessedMessage,
  ): Promise<ChangeOutcome<T>> {
    return this.prisma.$transaction(async (transaction): Promise<ChangeOutcome<T>> => {
      // The lock keeps a review and a validation of the same purchase from overwriting each other.
      const locked = await transaction.$queryRaw<PurchaseRow[]>`
        SELECT id FROM purchases WHERE id = ${id}::uuid FOR UPDATE`;
      if (locked.length === 0) {
        return { status: 'not-found' };
      }
      if (
        processed !== undefined &&
        !(await this.inbox.claim(transaction, processed.consumer, processed.messageId))
      ) {
        return { status: 'already-processed' };
      }
      const purchase = toDomain(await transaction.purchase.findUniqueOrThrow({ where: { id } }));
      const change = apply(purchase);
      await transaction.purchase.update({ where: { id }, data: rowOf(purchase) });
      await this.outbox.add(transaction, [
        ...this.events.entriesFor(change.events ?? []),
        ...this.followUpOf(id, change.followUp),
      ]);
      return { status: 'changed', result: change.result };
    });
  }

  async listOfCustomer(
    customerId: string,
    filter: PageRequest & { status: PurchaseStatus | null },
  ): Promise<Page<Purchase>> {
    const where = { customerId, ...(filter.status === null ? {} : { status: filter.status }) };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.purchase.findMany({
        where,
        orderBy: [{ submittedAt: 'desc' }, { id: 'desc' }],
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
      }),
      this.prisma.purchase.count({ where }),
    ]);
    return { items: rows.map(toDomain), total };
  }

  async listUnderReview(page: PageRequest): Promise<Page<Purchase>> {
    const where = { status: PurchaseStatus.UNDER_REVIEW };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.purchase.findMany({
        where,
        orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
        skip: (page.page - 1) * page.pageSize,
        take: page.pageSize,
      }),
      this.prisma.purchase.count({ where }),
    ]);
    return { items: rows.map(toDomain), total };
  }

  /** The next validation goes through the outbox too, so it exists only if the change does. */
  private followUpOf(purchaseId: string, followUp: ValidationFollowUp | undefined): OutboxEntry[] {
    if (followUp === undefined) {
      return [];
    }
    const envelope = this.events.envelopeOf(outgoing(ValidatePurchase, { purchaseId }));
    if (followUp.kind === 'retry') {
      return [
        {
          exchange: DEFAULT_EXCHANGE,
          routingKey: delayQueueOf(VALIDATION_QUEUE),
          envelope,
          expirationMs: followUp.afterMs,
        },
      ];
    }
    return [
      {
        exchange: DEFAULT_EXCHANGE,
        routingKey: deadLetterQueueOf(VALIDATION_QUEUE),
        envelope,
        headers: { [DEAD_LETTER_REASON_HEADER]: followUp.reason },
      },
    ];
  }
}

/**
 * FR-PU12, atomic under concurrency: the row of the day is incremented only below the limit, and
 * a concurrent submission of the same customer waits on the row lock and then sees the new count.
 */
async function claimDailySlot(
  transaction: Transaction,
  customerId: string,
  limit: DailyLimit,
): Promise<boolean> {
  const claimed = await transaction.$queryRaw<unknown[]>`
    INSERT INTO daily_submissions (customer_id, day, count)
    VALUES (${customerId}::uuid, ${limit.day}::date, 1)
    ON CONFLICT (customer_id, day) DO UPDATE SET count = daily_submissions.count + 1
    WHERE daily_submissions.count < ${limit.limit}
    RETURNING count`;
  return claimed.length === 1;
}

function rowOf(purchase: Purchase): PurchaseRow {
  const props = purchase.toProps();
  const day = props.reference.contingencyIssueDay;
  return {
    id: props.id,
    customerId: props.customerId,
    invoiceKey: props.reference.key.value,
    contingencyIssueDay: day === null ? null : new Date(Date.UTC(day.year, day.month - 1, day.day)),
    status: props.status,
    statusReason: props.statusReason,
    storeId: props.storeId,
    amountCents: props.amount === null ? null : BigInt(props.amount.cents),
    issuedAt: props.issuedAt,
    reviewerId: props.review?.reviewerId ?? null,
    reviewReason: props.review?.reason ?? null,
    reviewedAt: props.review?.reviewedAt ?? null,
    submittedAt: props.submittedAt,
    updatedAt: props.updatedAt,
  };
}

function toDomain(row: PurchaseRow): Purchase {
  const day = row.contingencyIssueDay;
  return Purchase.restore({
    id: row.id,
    customerId: row.customerId,
    reference: InvoiceReference.restore(
      InvoiceKey.parse(row.invoiceKey),
      day === null
        ? null
        : { year: day.getUTCFullYear(), month: day.getUTCMonth() + 1, day: day.getUTCDate() },
    ),
    status: PurchaseStatus[row.status],
    statusReason: row.statusReason,
    storeId: row.storeId,
    amount: row.amountCents === null ? null : Money.fromCents(Number(row.amountCents)),
    issuedAt: row.issuedAt,
    review:
      row.reviewerId === null || row.reviewReason === null || row.reviewedAt === null
        ? null
        : { reviewerId: row.reviewerId, reason: row.reviewReason, reviewedAt: row.reviewedAt },
    submittedAt: row.submittedAt,
    updatedAt: row.updatedAt,
  });
}
