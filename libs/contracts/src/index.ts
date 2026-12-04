import type { MessageContract } from './envelope';
import { AllSessionsRevoked, SessionRevoked, UserRegistered } from './identity';
import {
  PurchaseApproved,
  PurchaseRejected,
  StoreRegistered,
  StoreUpdated,
  ValidatePurchase,
} from './purchases';

export * from './envelope';
export * from './identity';
export * from './purchases';

export const MESSAGE_CONTRACTS: readonly MessageContract[] = [
  UserRegistered,
  SessionRevoked,
  AllSessionsRevoked,
  StoreRegistered,
  StoreUpdated,
  PurchaseApproved,
  PurchaseRejected,
  ValidatePurchase,
];

export function contractOf(type: string): MessageContract | undefined {
  return MESSAGE_CONTRACTS.find((contract) => contract.type === type);
}
