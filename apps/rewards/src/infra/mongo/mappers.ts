import { type FailureReason, Redemption, type RedemptionStatus } from '../../domain/redemption';
import {
  type FundedBy,
  Reward,
  type RewardDetails,
  type RewardSnapshot,
} from '../../domain/reward';
import type { StoreCopy } from '../../domain/store';
import { Voucher } from '../../domain/voucher';
import type {
  DetailsDocument,
  RedemptionDocument,
  RewardDocument,
  SnapshotDocument,
  StoreDocument,
  VoucherDocument,
} from './models';

export function detailsDocument(details: RewardDetails): DetailsDocument {
  return { ...details };
}

function detailsOf(document: DetailsDocument): RewardDetails {
  switch (document.type) {
    case 'PARKING':
      return { type: 'PARKING', hours: Number(document.hours) };
    case 'CINEMA':
      return { type: 'CINEMA', tickets: Number(document.tickets) };
    default:
      return {
        type: 'STORE_DISCOUNT',
        storeId: String(document.storeId),
        percentOff: Number(document.percentOff),
      };
  }
}

export function rewardDocument(reward: Reward): RewardDocument {
  const { id, details, ...props } = reward.toProps();
  return { _id: id, ...props, ...detailsDocument(details) };
}

export function rewardOf(document: RewardDocument): Reward {
  return Reward.restore({
    id: document._id,
    title: document.title,
    description: document.description,
    details: detailsOf(document),
    pointsCost: document.pointsCost,
    stock: document.stock,
    displayFrom: document.displayFrom,
    displayUntil: document.displayUntil ?? null,
    fundedBy: document.fundedBy as FundedBy,
    active: document.active,
    createdBy: document.createdBy,
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
  });
}

export function storeDocument(store: StoreCopy): StoreDocument {
  return {
    _id: store.storeId,
    name: store.name,
    category: store.category,
    active: store.active,
    revision: store.revision,
  };
}

export function storeOf(document: StoreDocument): StoreCopy {
  return {
    storeId: document._id,
    name: document.name,
    category: document.category,
    active: document.active,
    revision: document.revision,
  };
}

function snapshotDocument(snapshot: RewardSnapshot): SnapshotDocument {
  return { ...snapshot, details: detailsDocument(snapshot.details) };
}

function snapshotOf(document: SnapshotDocument): RewardSnapshot {
  return {
    rewardId: document.rewardId,
    title: document.title,
    details: detailsOf(document.details),
    fundedBy: document.fundedBy as FundedBy,
    pointsCost: document.pointsCost,
  };
}

export function redemptionDocument(redemption: Redemption): RedemptionDocument {
  const { id, reward, ...props } = redemption.toProps();
  return { _id: id, ...props, reward: snapshotDocument(reward) };
}

export function redemptionOf(document: RedemptionDocument): Redemption {
  return Redemption.restore({
    id: document._id,
    customerId: document.customerId,
    reward: snapshotOf(document.reward),
    idempotencyKey: document.idempotencyKey,
    status: document.status as RedemptionStatus,
    failureReason: (document.failureReason ?? null) as FailureReason | null,
    voucherId: document.voucherId ?? null,
    requestedAt: document.requestedAt,
    debitDeadline: document.debitDeadline,
    settledAt: document.settledAt ?? null,
    cancelledAt: document.cancelledAt ?? null,
  });
}

export function voucherDocument(voucher: Voucher): VoucherDocument {
  const { id, reward, ...props } = voucher.toProps();
  return { _id: id, ...props, reward: snapshotDocument(reward) };
}

export function voucherOf(document: VoucherDocument): Voucher {
  return Voucher.restore({
    id: document._id,
    code: document.code,
    redemptionId: document.redemptionId,
    customerId: document.customerId,
    reward: snapshotOf(document.reward),
    issuedAt: document.issuedAt,
    expiresAt: document.expiresAt,
    usedAt: document.usedAt ?? null,
    usedBy: document.usedBy ?? null,
  });
}
