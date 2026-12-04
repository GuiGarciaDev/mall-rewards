import type { Outgoing } from '@mall/contracts';
import type { Cnpj } from '../domain/cnpj';
import type { InvoiceKey } from '../domain/invoice-key';
import type { Purchase, PurchaseStatus } from '../domain/purchase';
import type { Store } from '../domain/store';
import type { InvoiceLookup } from '../domain/validation-policy';

/** NFR-PU01: SEFAZ as Purchases sees it. Technical failures come back as `unavailable`. */
export interface InvoiceValidatorPort {
  lookup(key: InvoiceKey): Promise<InvoiceLookup>;
}

export interface PageRequest {
  /** From 1. */
  page: number;
  pageSize: number;
}

export interface Page<T> {
  items: T[];
  total: number;
}

/**
 * Every write takes the events of the change, which the adapter stores in the same transaction
 * (NFR-G09): an event exists if and only if its change was committed.
 */
export interface StoreRepository {
  /** Throws `StoreAlreadyRegisteredError` for a CNPJ already registered. */
  add(store: Store, events: readonly Outgoing[]): Promise<void>;
  /** Throws `StoreChangedConcurrentlyError` if the stored revision is not the one before. */
  save(store: Store, events: readonly Outgoing[]): Promise<void>;
  findById(id: string): Promise<Store | null>;
  findByCnpj(cnpj: Cnpj): Promise<Store | null>;
  /** By name, then id. */
  list(page: PageRequest): Promise<Page<Store>>;
}

/** The local copy of the users Identity registered (FR-ID12), for the CPF check of FR-PU05. */
export interface Customer {
  id: string;
  cpf: string | null;
}

export interface CustomerDirectory {
  find(customerId: string): Promise<Customer | null>;
  /** Idempotent: the copy already stored is kept, since a registration never changes. */
  register(customer: Customer): Promise<void>;
}

/** FR-PU12: the day a submission counts towards and how many that day allows. */
export interface DailyLimit {
  day: string;
  limit: number;
}

/** `duplicate`: another submission of the key won a race; nothing was written. */
export type SubmissionOutcome = 'created' | 'duplicate' | 'limit-reached';

/** What happens next to the validation of a purchase, besides its integration events. */
export type ValidationFollowUp =
  { kind: 'retry'; afterMs: number } | { kind: 'dead-letter'; reason: string };

export interface PurchaseChange<T> {
  result: T;
  events?: readonly Outgoing[];
  followUp?: ValidationFollowUp;
}

/** A message whose effect is this change: the change happens at most once per message (NFR-G07). */
export interface ProcessedMessage {
  consumer: string;
  messageId: string;
}

export type ChangeOutcome<T> =
  { status: 'changed'; result: T } | { status: 'not-found' } | { status: 'already-processed' };

export interface PurchaseRepository {
  /**
   * In one transaction: takes a slot of the customer's day, stores the purchase and its events.
   * Without a slot or with the key already stored, nothing is written.
   */
  submit(
    purchase: Purchase,
    events: readonly Outgoing[],
    limit: DailyLimit,
  ): Promise<SubmissionOutcome>;
  findById(id: string): Promise<Purchase | null>;
  findByKey(key: InvoiceKey): Promise<Purchase | null>;
  /**
   * Runs `apply` on the stored purchase with no other change in between and stores the result,
   * its events and its follow-up in one transaction. An error thrown by `apply` writes nothing.
   */
  change<T>(
    id: string,
    apply: (purchase: Purchase) => PurchaseChange<T>,
    processed?: ProcessedMessage,
  ): Promise<ChangeOutcome<T>>;
  /** Newest submission first. */
  listOfCustomer(
    customerId: string,
    filter: PageRequest & { status: PurchaseStatus | null },
  ): Promise<Page<Purchase>>;
  /** Oldest in review first: the queue an admin works through (FR-PU09). */
  listUnderReview(page: PageRequest): Promise<Page<Purchase>>;
}

/** FR-PU15: the validation messages that were given up on. */
export interface ValidationDeadLetters {
  count(): Promise<number>;
  /** Moves up to `limit` messages back to the validation queue; returns how many moved. */
  reprocess(limit: number): Promise<number>;
}
