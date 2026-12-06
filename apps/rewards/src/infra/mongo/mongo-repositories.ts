import type { Outgoing } from '@mall/contracts';
import type { EventOutboxWriter, MongoInbox } from '@mall/messaging';
import type { ClientSession } from 'mongodb';
import type { QueryFilter } from 'mongoose';
import { IdempotencyKeyTakenError, VoucherCodeTakenError } from '../../application/errors';
import type {
  Catalog,
  CatalogQuery,
  Page,
  ProcessedMessage,
  RedemptionRepository,
  RewardsTransaction,
  StoreDirectory,
  Transactions,
  VoucherQuery,
  VoucherRepository,
} from '../../application/ports';
import type { Redemption, RedemptionStatus } from '../../domain/redemption';
import type { Reward } from '../../domain/reward';
import type { StoreCopy } from '../../domain/store';
import type { Voucher } from '../../domain/voucher';
import {
  redemptionDocument,
  redemptionOf,
  rewardDocument,
  rewardOf,
  storeDocument,
  storeOf,
  voucherDocument,
  voucherOf,
} from './mappers';
import type { RewardDocument, RewardsModels, VoucherDocument } from './models';

const DUPLICATE_KEY = 11000;

function isDuplicateKey(error: unknown, field: string): boolean {
  const candidate = error as { code?: unknown; keyPattern?: Record<string, unknown> } | null;
  return candidate?.code === DUPLICATE_KEY && field in (candidate.keyPattern ?? {});
}

/** FR-RW03: active and inside the display period at `now`. */
function displayedAt(now: Date): QueryFilter<RewardDocument> {
  return {
    active: true,
    displayFrom: { $lte: now },
    $or: [{ displayUntil: null }, { displayUntil: { $gt: now } }],
  };
}

export class MongoCatalog implements Catalog {
  constructor(private readonly models: RewardsModels) {}

  async add(reward: Reward): Promise<void> {
    await this.models.rewardTypes[reward.type].create(rewardDocument(reward));
  }

  async save(reward: Reward): Promise<void> {
    const document = rewardDocument(reward);
    const fields: Partial<RewardDocument> = { ...document };
    delete fields._id;
    delete fields.type;
    delete fields.stock;
    await this.models.rewardTypes[document.type].updateOne(
      { _id: document._id },
      { $set: fields },
      { runValidators: true },
    );
  }

  async findById(id: string): Promise<Reward | null> {
    const document = await this.models.rewards.findById(id).lean<RewardDocument>();
    return document === null ? null : rewardOf(document);
  }

  async adjustStock(id: string, delta: number, maxStock: number): Promise<Reward | null> {
    const document = await this.models.rewards
      .findOneAndUpdate(
        { _id: id, stock: delta < 0 ? { $gte: -delta } : { $lte: maxStock - delta } },
        { $inc: { stock: delta } },
        { returnDocument: 'after' },
      )
      .lean<RewardDocument>();
    return document === null ? null : rewardOf(document);
  }

  async list(query: CatalogQuery): Promise<Page<Reward>> {
    const conditions: QueryFilter<RewardDocument>[] = [];
    if (query.displayedAt !== null) {
      conditions.push(displayedAt(query.displayedAt));
    }
    if (query.inStockOnly) {
      conditions.push({ stock: { $gt: 0 } });
    }
    if (query.types.length > 0) {
      conditions.push({ type: { $in: [...query.types] } });
    }
    if (query.storeId !== null) {
      conditions.push({ storeId: query.storeId });
    }
    if (query.fundedBy !== null) {
      conditions.push({ fundedBy: query.fundedBy });
    }
    if (query.maxPointsCost !== null) {
      conditions.push({ pointsCost: { $lte: query.maxPointsCost } });
    }
    if (query.excludeStoreIds.length > 0) {
      conditions.push({ storeId: { $nin: [...query.excludeStoreIds] } });
    }
    const filter = conditions.length === 0 ? {} : { $and: conditions };
    const [documents, total] = await Promise.all([
      this.models.rewards
        .find(filter)
        .sort({ pointsCost: 1, _id: 1 })
        .skip(query.offset)
        .limit(query.limit)
        .lean<RewardDocument[]>(),
      this.models.rewards.countDocuments(filter),
    ]);
    return { items: documents.map(rewardOf), total };
  }
}

export class MongoStoreDirectory implements StoreDirectory {
  constructor(private readonly models: RewardsModels) {}

  async apply(store: StoreCopy): Promise<boolean> {
    const { _id, ...fields } = storeDocument(store);
    try {
      const result = await this.models.stores.updateOne(
        { _id, revision: { $lt: store.revision } },
        { $set: fields },
        { upsert: true },
      );
      return result.modifiedCount + result.upsertedCount === 1;
    } catch (error) {
      // The stored copy is as new or newer: the filter missed it and the upsert hit its _id.
      if (isDuplicateKey(error, '_id')) {
        return false;
      }
      throw error;
    }
  }

  async findById(storeId: string): Promise<StoreCopy | null> {
    const document = await this.models.stores.findById(storeId).lean();
    return document === null ? null : storeOf(document);
  }

  async findByIds(storeIds: readonly string[]): Promise<StoreCopy[]> {
    const documents = await this.models.stores.find({ _id: { $in: [...storeIds] } }).lean();
    return documents.map(storeOf);
  }

  async inactiveIds(): Promise<string[]> {
    const documents = await this.models.stores.find({ active: false }, { _id: 1 }).lean();
    return documents.map((document) => document._id);
  }
}

export class MongoRedemptions implements RedemptionRepository {
  constructor(private readonly models: RewardsModels) {}

  async findById(id: string): Promise<Redemption | null> {
    const document = await this.models.redemptions.findById(id).lean();
    return document === null ? null : redemptionOf(document);
  }

  async findByIdempotencyKey(
    customerId: string,
    idempotencyKey: string,
  ): Promise<Redemption | null> {
    const document = await this.models.redemptions.findOne({ customerId, idempotencyKey }).lean();
    return document === null ? null : redemptionOf(document);
  }

  async findOverdue(now: Date, limit: number): Promise<Redemption[]> {
    const documents = await this.models.redemptions
      .find({ status: 'PENDING_DEBIT', debitDeadline: { $lt: now } })
      .sort({ debitDeadline: 1, _id: 1 })
      .limit(limit)
      .lean();
    return documents.map(redemptionOf);
  }
}

export class MongoVouchers implements VoucherRepository {
  constructor(private readonly models: RewardsModels) {}

  async findById(id: string): Promise<Voucher | null> {
    const document = await this.models.vouchers.findById(id).lean();
    return document === null ? null : voucherOf(document);
  }

  async findByCode(code: string): Promise<Voucher | null> {
    const document = await this.models.vouchers.findOne({ code }).lean();
    return document === null ? null : voucherOf(document);
  }

  async listByCustomer(customerId: string, query: VoucherQuery): Promise<Page<Voucher>> {
    const filter: QueryFilter<VoucherDocument> = { customerId };
    switch (query.status) {
      case 'USED':
        filter.usedAt = { $ne: null };
        break;
      case 'ISSUED':
        filter.usedAt = null;
        filter.expiresAt = { $gt: query.now };
        break;
      case 'EXPIRED':
        filter.usedAt = null;
        filter.expiresAt = { $lte: query.now };
        break;
      default:
        break;
    }
    const [documents, total] = await Promise.all([
      this.models.vouchers
        .find(filter)
        .sort({ issuedAt: -1, _id: -1 })
        .skip(query.offset)
        .limit(query.limit)
        .lean(),
      this.models.vouchers.countDocuments(filter),
    ]);
    return { items: documents.map(voucherOf), total };
  }

  async saveUse(voucher: Voucher): Promise<boolean> {
    const { usedAt, usedBy } = voucher.toProps();
    const result = await this.models.vouchers.updateOne(
      { _id: voucher.id, usedAt: null },
      { $set: { usedAt, usedBy } },
    );
    return result.modifiedCount === 1;
  }
}

/**
 * Runs the saga's writes in a MongoDB transaction (NFR-RW02). `withTransaction` runs the work
 * again on a transient error, such as the write conflict of two transactions on one redemption,
 * so the work reads what it changes inside the transaction.
 */
export class MongoTransactions implements Transactions {
  constructor(
    private readonly models: RewardsModels,
    private readonly events: EventOutboxWriter<ClientSession>,
    private readonly inbox: MongoInbox,
  ) {}

  async run<T>(work: (transaction: RewardsTransaction) => Promise<T>): Promise<T> {
    const session = this.models.connection.getClient().startSession();
    try {
      return await session.withTransaction(
        () => work(new MongoTransaction(this.models, session, this.events, this.inbox)),
        { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } },
      );
    } finally {
      await session.endSession();
    }
  }
}

class MongoTransaction implements RewardsTransaction {
  constructor(
    private readonly models: RewardsModels,
    private readonly session: ClientSession,
    private readonly events: EventOutboxWriter<ClientSession>,
    private readonly inbox: MongoInbox,
  ) {}

  claim(message: ProcessedMessage): Promise<boolean> {
    return this.inbox.claim(this.session, message.consumer, message.messageId);
  }

  async takeStock(rewardId: string, now: Date): Promise<boolean> {
    const result = await this.models.rewards.updateOne(
      { $and: [{ _id: rewardId, stock: { $gt: 0 } }, displayedAt(now)] },
      { $inc: { stock: -1 } },
      { session: this.session },
    );
    return result.modifiedCount === 1;
  }

  async returnStock(rewardId: string): Promise<void> {
    await this.models.rewards.updateOne(
      { _id: rewardId },
      { $inc: { stock: 1 } },
      { session: this.session },
    );
  }

  async addRedemption(redemption: Redemption): Promise<void> {
    try {
      await this.models.redemptions.create([redemptionDocument(redemption)], {
        session: this.session,
      });
    } catch (error) {
      if (isDuplicateKey(error, 'idempotencyKey')) {
        throw new IdempotencyKeyTakenError();
      }
      throw error;
    }
  }

  async findRedemption(id: string): Promise<Redemption | null> {
    const document = await this.models.redemptions.findById(id).session(this.session).lean();
    return document === null ? null : redemptionOf(document);
  }

  async saveRedemption(redemption: Redemption, from: RedemptionStatus): Promise<boolean> {
    const { _id, ...fields } = redemptionDocument(redemption);
    const result = await this.models.redemptions.updateOne(
      { _id, status: from },
      { $set: fields },
      { session: this.session },
    );
    return result.matchedCount === 1;
  }

  async addVoucher(voucher: Voucher): Promise<void> {
    try {
      await this.models.vouchers.create([voucherDocument(voucher)], { session: this.session });
    } catch (error) {
      if (isDuplicateKey(error, 'code')) {
        throw new VoucherCodeTakenError();
      }
      throw error;
    }
  }

  publish(events: readonly Outgoing[]): Promise<void> {
    return this.events.add(this.session, events);
  }
}
