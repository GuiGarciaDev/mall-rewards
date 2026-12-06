import type { Outgoing } from '@mall/contracts';
import type { EarningRule } from '../domain/earning-rule';
import type { LedgerEntry, LedgerEntryType, LedgerOrigin, Posting } from '../domain/ledger-entry';

/** A message whose effect is this change: the change happens at most once (NFR-WA01). */
export interface ProcessedMessage {
  consumer: string;
  messageId: string;
}

/** `version` grows with every entry, so a newer balance can always be told from an older one. */
export interface WalletBalance {
  customerId: string;
  balance: number;
  version: number;
}

export type PostingResult =
  | { status: 'posted'; entry: LedgerEntry; wallet: WalletBalance }
  /** NFR-WA02 NFR-WA03: the entry would leave the balance negative; nothing was posted. */
  | { status: 'insufficient-balance' }
  | { status: 'no-wallet' }
  /** The origin was already posted with this type: the stored entry, nothing new. */
  | { status: 'duplicate'; entry: LedgerEntry }
  | { status: 'already-processed' };

export interface PostOptions {
  /** Creates an empty wallet first when there is none: a credit may arrive before UserRegistered. */
  openWallet: boolean;
  processed?: ProcessedMessage;
  /**
   * The events of the outcome, stored in the same transaction (NFR-G09). Not called for a message
   * already processed, whose events were stored the first time.
   */
  eventsFor?: (result: PostingResult) => readonly Outgoing[];
}

export interface StatementQuery {
  /** Only entries before this sequence (the cursor), newest first. */
  beforeSequence: number | null;
  types: readonly LedgerEntryType[];
  /** On `recordedAt`, half-open: `from` included, `to` excluded. */
  from: Date | null;
  to: Date | null;
  limit: number;
}

export interface Ledger {
  /** FR-WA01. Idempotent: an existing wallet is left as it is. */
  open(customerId: string, now: Date): Promise<void>;
  /**
   * In one transaction: claims the message, refuses an origin already posted, applies the points
   * to the balance only if it stays non-negative, appends the entry and stores the events.
   */
  post(posting: Posting, options: PostOptions): Promise<PostingResult>;
  findWallet(customerId: string): Promise<WalletBalance | null>;
  findByOrigin(
    type: LedgerEntryType,
    origin: { type: LedgerOrigin; id: string },
  ): Promise<LedgerEntry | null>;
  /** FR-WA08: newest first. */
  statement(customerId: string, query: StatementQuery): Promise<LedgerEntry[]>;
}

export interface EarningRuleRepository {
  /** Throws `RuleOverlapError` when another rule of the category shares an instant with it. */
  add(rule: EarningRule): Promise<void>;
  /** Throws `RuleOverlapError` as `add`. */
  save(rule: EarningRule): Promise<void>;
  remove(id: string): Promise<void>;
  findById(id: string): Promise<EarningRule | null>;
  /** FR-WA02: the rule of the category in force at that instant, if any. */
  findInForce(category: string, at: Date): Promise<EarningRule | null>;
  /** By category, then start. */
  list(filter: { category: string | null }): Promise<EarningRule[]>;
}

/**
 * NFR-WA04. A cache only: a failure to read is a miss and a failure to write is ignored, since
 * Postgres stays the source of truth and every decision reads it.
 */
export interface BalanceCache {
  get(customerId: string): Promise<WalletBalance | null>;
  /** Keeps the stored balance when its version is the same or newer (ADR 0018). */
  put(balance: WalletBalance): Promise<void>;
}
