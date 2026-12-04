import type { Cnpj } from './cnpj';
import type { CalendarDay, InvoiceReference } from './invoice-reference';
import type { Money } from './money';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export const APPROVAL_WINDOW_MS = 30 * DAY_MS;
export const CONTINGENCY_WINDOW_MS = 24 * HOUR_MS;

// Brazil spans UTC-2 to UTC-5. A calendar day starts earliest at 00:00 UTC-2 and ends latest at
// 24:00 UTC-5, so these bounds hold for an invoice issued in any state.
const EARLIEST_OFFSET_MS = 2 * HOUR_MS;
const LATEST_OFFSET_MS = 5 * HOUR_MS;

export interface SefazInvoice {
  cnpj: Cnpj;
  issuedAt: Date;
  total: Money;
  buyerCpf: string | null;
}

export type InvoiceLookup =
  { status: 'found'; invoice: SefazInvoice } | { status: 'not-found' } | { status: 'unavailable' };

/** The store registered under the CNPJ of the access key, if any. */
export interface StoreSnapshot {
  id: string;
  active: boolean;
}

export enum RejectionReason {
  ISSUED_OVER_30_DAYS_AGO = 'ISSUED_OVER_30_DAYS_AGO',
  CPF_MISMATCH = 'CPF_MISMATCH',
  INVOICE_NOT_FOUND = 'INVOICE_NOT_FOUND',
}

export enum ReviewReason {
  STORE_NOT_REGISTERED = 'STORE_NOT_REGISTERED',
  STORE_INACTIVE = 'STORE_INACTIVE',
  ISSUER_MISMATCH = 'ISSUER_MISMATCH',
  VALIDATION_WINDOW_EXPIRED = 'VALIDATION_WINDOW_EXPIRED',
}

export enum DelayReason {
  SEFAZ_UNAVAILABLE = 'SEFAZ_UNAVAILABLE',
  CONTINGENCY_INVOICE_NOT_YET_AVAILABLE = 'CONTINGENCY_INVOICE_NOT_YET_AVAILABLE',
}

/** What SEFAZ said about an invoice sent to review, so the reviewer need not look it up again. */
export interface InvoiceFacts {
  amount: Money;
  issuedAt: Date;
}

export type ValidationDecision =
  | { outcome: 'APPROVED'; storeId: string; amount: Money; issuedAt: Date }
  | { outcome: 'REJECTED'; reason: RejectionReason }
  | { outcome: 'UNDER_REVIEW'; reason: ReviewReason; invoice: InvoiceFacts | null }
  | { outcome: 'VALIDATION_DELAYED'; reason: DelayReason };

export interface ValidationInput {
  reference: InvoiceReference;
  // Null for a user registered without a CPF: an invoice that names a buyer then never matches.
  customerCpf: string | null;
  submittedAt: Date;
  lookup: InvoiceLookup;
  store: StoreSnapshot | null;
  now: Date;
}

export interface ValidationSettings {
  /** How long after the submission an unavailable SEFAZ keeps the purchase waiting (FR-PU08). */
  retryWindowMs: number;
}

export class ValidationPolicy {
  constructor(private readonly settings: ValidationSettings) {}

  decide(input: ValidationInput): ValidationDecision {
    switch (input.lookup.status) {
      case 'found':
        return this.decideFound(input, input.lookup.invoice);
      case 'not-found':
        return this.decideNotFound(input);
      case 'unavailable':
        return this.decideUnavailable(input);
    }
  }

  private decideFound(input: ValidationInput, invoice: SefazInvoice): ValidationDecision {
    const facts: InvoiceFacts = { amount: invoice.total, issuedAt: invoice.issuedAt };
    if (!invoice.cnpj.equals(input.reference.key.issuerCnpj)) {
      return { outcome: 'UNDER_REVIEW', reason: ReviewReason.ISSUER_MISMATCH, invoice: facts };
    }
    // Measured from the submission, so a SEFAZ outage never costs the customer the purchase.
    if (input.submittedAt.getTime() - invoice.issuedAt.getTime() > APPROVAL_WINDOW_MS) {
      return { outcome: 'REJECTED', reason: RejectionReason.ISSUED_OVER_30_DAYS_AGO };
    }
    if (invoice.buyerCpf !== null && invoice.buyerCpf !== input.customerCpf) {
      return { outcome: 'REJECTED', reason: RejectionReason.CPF_MISMATCH };
    }
    if (input.store === null) {
      return { outcome: 'UNDER_REVIEW', reason: ReviewReason.STORE_NOT_REGISTERED, invoice: facts };
    }
    if (!input.store.active) {
      return { outcome: 'UNDER_REVIEW', reason: ReviewReason.STORE_INACTIVE, invoice: facts };
    }
    return {
      outcome: 'APPROVED',
      storeId: input.store.id,
      amount: invoice.total,
      issuedAt: invoice.issuedAt,
    };
  }

  private decideNotFound(input: ValidationInput): ValidationDecision {
    const issueDay = input.reference.contingencyIssueDay;
    if (issueDay !== null && mayStillBeTransmitted(issueDay, input.submittedAt, input.now)) {
      return {
        outcome: 'VALIDATION_DELAYED',
        reason: DelayReason.CONTINGENCY_INVOICE_NOT_YET_AVAILABLE,
      };
    }
    return { outcome: 'REJECTED', reason: RejectionReason.INVOICE_NOT_FOUND };
  }

  private decideUnavailable(input: ValidationInput): ValidationDecision {
    if (input.now.getTime() - input.submittedAt.getTime() < this.settings.retryWindowMs) {
      return { outcome: 'VALIDATION_DELAYED', reason: DelayReason.SEFAZ_UNAVAILABLE };
    }
    return {
      outcome: 'UNDER_REVIEW',
      reason: ReviewReason.VALIDATION_WINDOW_EXPIRED,
      invoice: null,
    };
  }
}

/**
 * FR-PU08b with the day of the QR code: the invoice may have been issued as late as the end of that
 * day, so it waits until 24h after that. A day that had not started by the submission is false.
 */
function mayStillBeTransmitted(day: CalendarDay, submittedAt: Date, now: Date): boolean {
  const midnightUtc = Date.UTC(day.year, day.month - 1, day.day);
  const earliestStart = midnightUtc + EARLIEST_OFFSET_MS;
  const latestEnd = midnightUtc + DAY_MS + LATEST_OFFSET_MS;
  return (
    submittedAt.getTime() >= earliestStart && now.getTime() - latestEnd < CONTINGENCY_WINDOW_MS
  );
}
