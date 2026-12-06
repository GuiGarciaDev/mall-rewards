import { InvalidRewardError, OutOfStockError, RewardNotAvailableError } from './errors';

export const REWARD_TYPES = ['PARKING', 'CINEMA', 'STORE_DISCOUNT'] as const;
export type RewardType = (typeof REWARD_TYPES)[number];

export const FUNDERS = ['MALL', 'STORE'] as const;
export type FundedBy = (typeof FUNDERS)[number];

/** What each type of reward gives (FR-RW01); stored as a Mongoose discriminator (NFR-RW01). */
export type RewardDetails =
  | { type: 'PARKING'; hours: number }
  | { type: 'CINEMA'; tickets: number }
  | { type: 'STORE_DISCOUNT'; storeId: string; percentOff: number };

export interface DetailsInput {
  type: string;
  hours?: number | undefined;
  tickets?: number | undefined;
  storeId?: string | undefined;
  percentOff?: number | undefined;
}

export const LIMITS = {
  titleLength: 120,
  descriptionLength: 1_000,
  maxPointsCost: 10_000_000,
  maxStock: 1_000_000,
  maxHours: 24,
  maxTickets: 10,
  maxPercentOff: 100,
} as const;

export interface RewardProps {
  id: string;
  title: string;
  description: string;
  details: RewardDetails;
  pointsCost: number;
  /** Units still available; reserved by a redemption, returned when it fails (NFR-RW03). */
  stock: number;
  /** Inclusive. */
  displayFrom: Date;
  /** Exclusive; `null` is open-ended. */
  displayUntil: Date | null;
  fundedBy: FundedBy;
  active: boolean;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

/** The fields of the type to change; the type itself never changes. */
export type DetailChanges = Omit<DetailsInput, 'type'>;

export interface RewardChanges {
  title?: string;
  description?: string;
  details?: DetailChanges;
  pointsCost?: number;
  displayFrom?: Date;
  displayUntil?: Date | null;
  fundedBy?: string;
  active?: boolean;
}

/** The fields a redemption and its voucher keep, so a later change to the reward never alters them. */
export interface RewardSnapshot {
  rewardId: string;
  title: string;
  details: RewardDetails;
  fundedBy: FundedBy;
  pointsCost: number;
}

/**
 * FR-RW01: a reward of the catalog. Its stock is not changed here: it moves only through the
 * conditional updates of the repository, so concurrent redemptions never oversell (NFR-RW03).
 */
export class Reward {
  private constructor(private props: RewardProps) {}

  static create(input: {
    id: string;
    title: string;
    description: string;
    details: DetailsInput;
    pointsCost: number;
    stock: number;
    displayFrom: Date;
    displayUntil: Date | null;
    fundedBy: string;
    createdBy: string;
    now: Date;
  }): Reward {
    assertStock(input.stock);
    const props: RewardProps = {
      id: input.id,
      title: '',
      description: '',
      details: detailsOf(input.details),
      pointsCost: 0,
      stock: input.stock,
      displayFrom: input.displayFrom,
      displayUntil: input.displayUntil,
      fundedBy: 'MALL',
      active: true,
      createdBy: input.createdBy,
      createdAt: input.now,
      updatedAt: input.now,
    };
    return new Reward(
      validated(props, {
        title: input.title,
        description: input.description,
        pointsCost: input.pointsCost,
        fundedBy: input.fundedBy,
      }),
    );
  }

  static restore(props: RewardProps): Reward {
    return new Reward({ ...props });
  }

  get id(): string {
    return this.props.id;
  }

  get type(): RewardType {
    return this.props.details.type;
  }

  get details(): RewardDetails {
    return this.props.details;
  }

  get storeId(): string | null {
    return this.props.details.type === 'STORE_DISCOUNT' ? this.props.details.storeId : null;
  }

  get pointsCost(): number {
    return this.props.pointsCost;
  }

  get stock(): number {
    return this.props.stock;
  }

  /** FR-RW03: active and inside its display period. */
  isDisplayedAt(now: Date): boolean {
    return (
      this.props.active &&
      this.props.displayFrom.getTime() <= now.getTime() &&
      (this.props.displayUntil === null || now.getTime() < this.props.displayUntil.getTime())
    );
  }

  /** FR-RW05: what the conditional reservation of the repository checks again under concurrency. */
  assertRedeemable(now: Date): void {
    if (!this.isDisplayedAt(now)) {
      throw new RewardNotAvailableError();
    }
    if (this.props.stock <= 0) {
      throw new OutOfStockError();
    }
  }

  /** Vouchers already issued keep the reward as it was when they were redeemed. */
  change(changes: RewardChanges, now: Date): void {
    const next: RewardProps = { ...this.props, updatedAt: now };
    if (changes.details !== undefined) {
      next.details = detailsOf({ ...this.props.details, ...definedFields(changes.details) });
    }
    if (changes.displayFrom !== undefined) {
      next.displayFrom = changes.displayFrom;
    }
    if (changes.displayUntil !== undefined) {
      next.displayUntil = changes.displayUntil;
    }
    if (changes.active !== undefined) {
      next.active = changes.active;
    }
    this.props = validated(next, {
      title: changes.title ?? next.title,
      description: changes.description ?? next.description,
      pointsCost: changes.pointsCost ?? next.pointsCost,
      fundedBy: changes.fundedBy ?? next.fundedBy,
    });
  }

  snapshot(): RewardSnapshot {
    return {
      rewardId: this.props.id,
      title: this.props.title,
      details: { ...this.props.details },
      fundedBy: this.props.fundedBy,
      pointsCost: this.props.pointsCost,
    };
  }

  toProps(): RewardProps {
    return { ...this.props, details: { ...this.props.details } };
  }
}

/** FR-RW01: exactly the fields of the type, each within its limits. */
export function detailsOf(input: DetailsInput): RewardDetails {
  const present = (['hours', 'tickets', 'storeId', 'percentOff'] as const).filter(
    (field) => input[field] !== undefined,
  );
  const expect = (fields: readonly string[]) => {
    const foreign = present.filter((field) => !fields.includes(field));
    if (foreign.length > 0) {
      throw new InvalidRewardError(`${foreign.join(', ')} do not apply to ${input.type}`);
    }
  };
  switch (input.type) {
    case 'PARKING':
      expect(['hours']);
      return { type: 'PARKING', hours: bounded(input.hours, 'hours', LIMITS.maxHours) };
    case 'CINEMA':
      expect(['tickets']);
      return { type: 'CINEMA', tickets: bounded(input.tickets, 'tickets', LIMITS.maxTickets) };
    case 'STORE_DISCOUNT':
      expect(['storeId', 'percentOff']);
      if (input.storeId === undefined || input.storeId.length === 0) {
        throw new InvalidRewardError('a store discount needs its storeId');
      }
      return {
        type: 'STORE_DISCOUNT',
        storeId: input.storeId,
        percentOff: bounded(input.percentOff, 'percentOff', LIMITS.maxPercentOff),
      };
    default:
      throw new InvalidRewardError(`the type must be one of ${REWARD_TYPES.join(', ')}`);
  }
}

/** A change of the stock by an admin: a whole number of units, never zero. */
export function assertStockDelta(delta: number): void {
  if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > LIMITS.maxStock) {
    throw new InvalidRewardError(
      `the stock change must be a whole number from 1 to ${String(LIMITS.maxStock)} units, up or down`,
    );
  }
}

function definedFields(changes: DetailChanges): DetailChanges {
  return Object.fromEntries(Object.entries(changes).filter(([, value]) => value !== undefined));
}

function bounded(value: number | undefined, field: string, max: number): number {
  if (value === undefined || !Number.isInteger(value) || value < 1 || value > max) {
    throw new InvalidRewardError(`${field} must be a whole number from 1 to ${String(max)}`);
  }
  return value;
}

function assertStock(stock: number): void {
  if (!Number.isInteger(stock) || stock < 0 || stock > LIMITS.maxStock) {
    throw new InvalidRewardError(
      `the stock must be a whole number from 0 to ${String(LIMITS.maxStock)}`,
    );
  }
}

function validated(
  props: RewardProps,
  fields: { title: string; description: string; pointsCost: number; fundedBy: string },
): RewardProps {
  const title = fields.title.trim();
  if (title.length === 0 || title.length > LIMITS.titleLength) {
    throw new InvalidRewardError(
      `the title must have 1 to ${String(LIMITS.titleLength)} characters`,
    );
  }
  const description = fields.description.trim();
  if (description.length > LIMITS.descriptionLength) {
    throw new InvalidRewardError(
      `the description must have at most ${String(LIMITS.descriptionLength)} characters`,
    );
  }
  if (
    !Number.isInteger(fields.pointsCost) ||
    fields.pointsCost < 1 ||
    fields.pointsCost > LIMITS.maxPointsCost
  ) {
    throw new InvalidRewardError(
      `the points cost must be a whole number from 1 to ${String(LIMITS.maxPointsCost)}`,
    );
  }
  if (!(FUNDERS as readonly string[]).includes(fields.fundedBy)) {
    throw new InvalidRewardError(`fundedBy must be one of ${FUNDERS.join(', ')}`);
  }
  const fundedBy = fields.fundedBy as FundedBy;
  if (fundedBy === 'STORE' && props.details.type !== 'STORE_DISCOUNT') {
    throw new InvalidRewardError('only a store discount can be funded by a store');
  }
  if (props.displayUntil !== null && props.displayUntil.getTime() <= props.displayFrom.getTime()) {
    throw new InvalidRewardError('the display period must end after it starts');
  }
  return { ...props, title, description, pointsCost: fields.pointsCost, fundedBy };
}
