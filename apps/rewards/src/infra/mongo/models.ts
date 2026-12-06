import { createMongoMessagingIndexes } from '@mall/messaging';
import { type Connection, type Model, Schema } from 'mongoose';
import { FAILURE_REASONS, REDEMPTION_STATUSES } from '../../domain/redemption';
import { FUNDERS, LIMITS, REWARD_TYPES, type RewardType } from '../../domain/reward';

export interface DetailsDocument {
  type: RewardType;
  hours?: number;
  tickets?: number;
  storeId?: string;
  percentOff?: number;
}

export interface RewardDocument extends DetailsDocument {
  _id: string;
  title: string;
  description: string;
  pointsCost: number;
  stock: number;
  displayFrom: Date;
  displayUntil: Date | null;
  fundedBy: string;
  active: boolean;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface StoreDocument {
  _id: string;
  name: string;
  category: string;
  active: boolean;
  revision: number;
}

export interface SnapshotDocument {
  rewardId: string;
  title: string;
  details: DetailsDocument;
  fundedBy: string;
  pointsCost: number;
}

export interface RedemptionDocument {
  _id: string;
  customerId: string;
  reward: SnapshotDocument;
  idempotencyKey: string;
  status: string;
  failureReason: string | null;
  voucherId: string | null;
  requestedAt: Date;
  debitDeadline: Date;
  settledAt: Date | null;
  cancelledAt: Date | null;
}

export interface VoucherDocument {
  _id: string;
  code: string;
  redemptionId: string;
  customerId: string;
  reward: SnapshotDocument;
  issuedAt: Date;
  expiresAt: Date;
  usedAt: Date | null;
  usedBy: string | null;
}

const OPTIONS = {
  versionKey: false,
  strict: 'throw',
  autoIndex: false,
  autoCreate: false,
} as const;

const wholeNumber = (min: number, max: number) => ({
  type: Number,
  required: true,
  min,
  max,
  validate: { validator: Number.isInteger, message: '{PATH} must be a whole number' },
});

const nullableDate = { type: Date, default: null };

/** NFR-RW01: the fields of each type, required by its discriminator. */
const DETAILS_FIELDS = {
  PARKING: { hours: wholeNumber(1, LIMITS.maxHours) },
  CINEMA: { tickets: wholeNumber(1, LIMITS.maxTickets) },
  STORE_DISCOUNT: {
    storeId: { type: String, required: true },
    percentOff: wholeNumber(1, LIMITS.maxPercentOff),
  },
} as const satisfies Record<RewardType, object>;

const rewardSchema = new Schema<RewardDocument>(
  {
    _id: { type: String, required: true },
    title: { type: String, required: true, maxlength: LIMITS.titleLength },
    description: { type: String, default: '', maxlength: LIMITS.descriptionLength },
    pointsCost: wholeNumber(1, LIMITS.maxPointsCost),
    stock: wholeNumber(0, LIMITS.maxStock),
    displayFrom: { type: Date, required: true },
    displayUntil: nullableDate,
    fundedBy: { type: String, required: true, enum: FUNDERS },
    active: { type: Boolean, required: true },
    createdBy: { type: String, required: true },
    createdAt: { type: Date, required: true },
    updatedAt: { type: Date, required: true },
  },
  { ...OPTIONS, collection: 'rewards', discriminatorKey: 'type' },
);
rewardSchema.index({ type: 1, pointsCost: 1 }, { name: 'rewards_type' });
rewardSchema.index({ storeId: 1 }, { name: 'rewards_store', sparse: true });
rewardSchema.index({ active: 1, pointsCost: 1 }, { name: 'rewards_status' });

const storeSchema = new Schema<StoreDocument>(
  {
    _id: { type: String, required: true },
    name: { type: String, required: true },
    category: { type: String, required: true },
    active: { type: Boolean, required: true },
    revision: wholeNumber(1, Number.MAX_SAFE_INTEGER),
  },
  { ...OPTIONS, collection: 'stores' },
);
storeSchema.index({ active: 1 }, { name: 'stores_status' });

const detailsSchema = new Schema<DetailsDocument>(
  {
    type: { type: String, required: true, enum: REWARD_TYPES },
    hours: Number,
    tickets: Number,
    storeId: String,
    percentOff: Number,
  },
  { _id: false, strict: 'throw' },
);

const snapshotSchema = new Schema<SnapshotDocument>(
  {
    rewardId: { type: String, required: true },
    title: { type: String, required: true },
    details: { type: detailsSchema, required: true },
    fundedBy: { type: String, required: true, enum: FUNDERS },
    pointsCost: wholeNumber(1, LIMITS.maxPointsCost),
  },
  { _id: false, strict: 'throw' },
);

const redemptionSchema = new Schema<RedemptionDocument>(
  {
    _id: { type: String, required: true },
    customerId: { type: String, required: true },
    reward: { type: snapshotSchema, required: true },
    idempotencyKey: { type: String, required: true },
    status: { type: String, required: true, enum: REDEMPTION_STATUSES },
    failureReason: { type: String, enum: [...FAILURE_REASONS, null], default: null },
    voucherId: { type: String, default: null },
    requestedAt: { type: Date, required: true },
    debitDeadline: { type: Date, required: true },
    settledAt: nullableDate,
    cancelledAt: nullableDate,
  },
  { ...OPTIONS, collection: 'redemptions' },
);
redemptionSchema.index(
  { customerId: 1, idempotencyKey: 1 },
  { name: 'redemptions_idempotency_key', unique: true },
);
redemptionSchema.index({ status: 1, debitDeadline: 1 }, { name: 'redemptions_status' });

const voucherSchema = new Schema<VoucherDocument>(
  {
    _id: { type: String, required: true },
    code: { type: String, required: true },
    redemptionId: { type: String, required: true },
    customerId: { type: String, required: true },
    reward: { type: snapshotSchema, required: true },
    issuedAt: { type: Date, required: true },
    expiresAt: { type: Date, required: true },
    usedAt: nullableDate,
    usedBy: { type: String, default: null },
  },
  { ...OPTIONS, collection: 'vouchers' },
);
voucherSchema.index({ code: 1 }, { name: 'vouchers_code', unique: true });
voucherSchema.index({ redemptionId: 1 }, { name: 'vouchers_redemption', unique: true });
voucherSchema.index({ customerId: 1, issuedAt: -1, _id: -1 }, { name: 'vouchers_customer' });
voucherSchema.index({ customerId: 1, usedAt: 1, expiresAt: 1 }, { name: 'vouchers_status' });

export interface RewardsModels {
  connection: Connection;
  rewards: Model<RewardDocument>;
  /** The model of each type, which validates its own fields. */
  rewardTypes: Record<RewardType, Model<RewardDocument>>;
  stores: Model<StoreDocument>;
  redemptions: Model<RedemptionDocument>;
  vouchers: Model<VoucherDocument>;
}

export function registerModels(connection: Connection): RewardsModels {
  const rewards = connection.model<RewardDocument>('Reward', rewardSchema);
  const rewardTypes = Object.fromEntries(
    REWARD_TYPES.map((type) => [
      type,
      rewards.discriminator<RewardDocument>(
        type,
        new Schema(DETAILS_FIELDS[type], { ...OPTIONS }),
        type,
      ),
    ]),
  ) as Record<RewardType, Model<RewardDocument>>;
  return {
    connection,
    rewards,
    rewardTypes,
    stores: connection.model<StoreDocument>('Store', storeSchema),
    redemptions: connection.model<RedemptionDocument>('Redemption', redemptionSchema),
    vouchers: connection.model<VoucherDocument>('Voucher', voucherSchema),
  };
}

/**
 * The database's own guard, as the CHECKs of the Postgres services: a write that skips the
 * schemas, direct or by `$inc`, still cannot leave a negative stock or a reward without the fields
 * of its type.
 */
export const REWARDS_VALIDATOR = {
  $and: [
    { stock: { $gte: 0 } },
    { pointsCost: { $gte: 1 } },
    {
      $or: [
        { type: 'PARKING', hours: { $gte: 1, $lte: LIMITS.maxHours } },
        { type: 'CINEMA', tickets: { $gte: 1, $lte: LIMITS.maxTickets } },
        {
          type: 'STORE_DISCOUNT',
          storeId: { $type: 'string' },
          percentOff: { $gte: 1, $lte: LIMITS.maxPercentOff },
        },
      ],
    },
  ],
};

/** Creates the collections, their validator and the indexes: the migration job of Rewards. */
export async function migrate(models: RewardsModels): Promise<void> {
  const db = models.connection.db;
  if (db === undefined) {
    throw new Error('the connection to MongoDB is not open');
  }
  const existing = new Set(
    (await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name),
  );
  if (existing.has('rewards')) {
    await db.command({
      collMod: 'rewards',
      validator: REWARDS_VALIDATOR,
      validationLevel: 'strict',
    });
  } else {
    await db.createCollection('rewards', {
      validator: REWARDS_VALIDATOR,
      validationLevel: 'strict',
    });
  }
  for (const model of [models.stores, models.redemptions, models.vouchers]) {
    if (!existing.has(model.collection.collectionName)) {
      await db.createCollection(model.collection.collectionName);
    }
  }
  for (const model of [models.rewards, models.stores, models.redemptions, models.vouchers]) {
    await model.syncIndexes();
  }
  await createMongoMessagingIndexes(db);
}
