import { z } from 'zod';
import { defineMessage, utcInstant, uuid } from './envelope';

const cnpjDigits = z.string().regex(/^\d{14}$/);
const category = z.string().min(1).max(40);
const amountCents = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

/**
 * The whole store, not the changed fields: a consumer keeps the copy with the highest `revision`,
 * so a late or repeated event never brings an older state back.
 */
const storeSnapshot = z.object({
  storeId: uuid,
  name: z.string().min(1).max(120),
  cnpj: cnpjDigits,
  category,
  active: z.boolean(),
  revision: z.number().int().positive(),
  occurredAt: utcInstant,
});

/** FR-PU02 */
export const StoreRegistered = defineMessage('StoreRegistered', 1, storeSnapshot);

/** FR-PU02 */
export const StoreUpdated = defineMessage('StoreUpdated', 1, storeSnapshot);

/** FR-PU14 */
export const PurchaseApproved = defineMessage(
  'PurchaseApproved',
  1,
  z.object({
    purchaseId: uuid,
    customerId: uuid,
    storeId: uuid,
    category,
    amountCents,
    approvedAt: utcInstant,
  }),
);

/** FR-PU14 */
export const PurchaseRejected = defineMessage(
  'PurchaseRejected',
  1,
  z.object({
    purchaseId: uuid,
    customerId: uuid,
    reason: z.string().min(1).max(500),
    rejectedAt: utcInstant,
  }),
);

/** Command of Purchases to its own validation worker (FR-PU04). */
export const ValidatePurchase = defineMessage(
  'ValidatePurchase',
  1,
  z.object({
    purchaseId: uuid,
  }),
);
