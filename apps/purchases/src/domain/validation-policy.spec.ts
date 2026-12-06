import { buildKey, OTHER_CNPJ, STORE_CNPJ } from '../../test/invoice-keys';
import { Cnpj } from './cnpj';
import { InvoiceKey } from './invoice-key';
import { type CalendarDay, InvoiceReference } from './invoice-reference';
import { Money } from './money';
import {
  DelayReason,
  type InvoiceLookup,
  RejectionReason,
  ReviewReason,
  type SefazInvoice,
  type StoreSnapshot,
  type ValidationInput,
  ValidationPolicy,
} from './validation-policy';

const MS = 1;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const CUSTOMER_CPF = '52998224725';
const SUBMITTED_AT = new Date('2026-12-10T15:00:00.000Z');
const STORE: StoreSnapshot = { id: 'store-1', active: true };

const policy = () => new ValidationPolicy({ retryWindowMs: 48 * HOUR });

function invoice(overrides: Partial<SefazInvoice> = {}): SefazInvoice {
  return {
    cnpj: Cnpj.create(STORE_CNPJ),
    issuedAt: new Date(SUBMITTED_AT.getTime() - DAY),
    total: Money.fromCents(15_990),
    buyerCpf: null,
    ...overrides,
  };
}

function found(overrides: Partial<SefazInvoice> = {}): InvoiceLookup {
  return { status: 'found', invoice: invoice(overrides) };
}

const keyReference = () => InvoiceReference.fromKey(InvoiceKey.parse(buildKey()));

function contingencyReference(day: CalendarDay): InvoiceReference {
  return InvoiceReference.restore(InvoiceKey.parse(buildKey({ emission: '9' })), day);
}

function input(overrides: Partial<ValidationInput> = {}): ValidationInput {
  return {
    reference: keyReference(),
    customerCpf: CUSTOMER_CPF,
    submittedAt: SUBMITTED_AT,
    lookup: found(),
    store: STORE,
    now: SUBMITTED_AT,
    ...overrides,
  };
}

function issuedBeforeSubmission(milliseconds: number): Date {
  return new Date(SUBMITTED_AT.getTime() - milliseconds);
}

describe('ValidationPolicy', () => {
  describe('invoice found', () => {
    it('FR-PU05: approves an invoice of an active store, issued recently, without a CPF', () => {
      const issuedAt = issuedBeforeSubmission(DAY);

      expect(policy().decide(input({ lookup: found({ issuedAt }) }))).toEqual({
        outcome: 'APPROVED',
        storeId: 'store-1',
        amount: Money.fromCents(15_990),
        issuedAt,
      });
    });

    it("FR-PU05: approves an invoice that carries the customer's CPF", () => {
      const decision = policy().decide(input({ lookup: found({ buyerCpf: CUSTOMER_CPF }) }));

      expect(decision.outcome).toBe('APPROVED');
    });

    it('FR-PU05: approves an invoice issued exactly 30 days before the submission', () => {
      const lookup = found({ issuedAt: issuedBeforeSubmission(30 * DAY) });

      expect(policy().decide(input({ lookup })).outcome).toBe('APPROVED');
    });

    it('FR-PU06: rejects an invoice issued 30 days and 1 ms before the submission', () => {
      const lookup = found({ issuedAt: issuedBeforeSubmission(30 * DAY + MS) });

      expect(policy().decide(input({ lookup }))).toEqual({
        outcome: 'REJECTED',
        reason: RejectionReason.ISSUED_OVER_30_DAYS_AGO,
      });
    });

    it('FR-PU05: counts the 30 days up to the submission, not up to a validation delayed by SEFAZ', () => {
      const lookup = found({ issuedAt: issuedBeforeSubmission(29 * DAY) });
      const now = new Date(SUBMITTED_AT.getTime() + 2 * DAY);

      expect(policy().decide(input({ lookup, now })).outcome).toBe('APPROVED');
    });

    it("FR-PU06: rejects an invoice whose CPF is not the customer's", () => {
      const lookup = found({ buyerCpf: '11144477735' });

      expect(policy().decide(input({ lookup }))).toEqual({
        outcome: 'REJECTED',
        reason: RejectionReason.CPF_MISMATCH,
      });
    });

    it('FR-PU07: sends an invoice of an unregistered CNPJ to review, with its amount and issue time', () => {
      expect(policy().decide(input({ store: null }))).toEqual({
        outcome: 'UNDER_REVIEW',
        reason: ReviewReason.STORE_NOT_REGISTERED,
        invoice: { amount: Money.fromCents(15_990), issuedAt: issuedBeforeSubmission(DAY) },
      });
    });

    it('FR-PU05: does not approve an invoice of an inactive store and sends it to review', () => {
      expect(policy().decide(input({ store: { id: 'store-1', active: false } }))).toEqual({
        outcome: 'UNDER_REVIEW',
        reason: ReviewReason.STORE_INACTIVE,
        invoice: { amount: Money.fromCents(15_990), issuedAt: issuedBeforeSubmission(DAY) },
      });
    });

    it('FR-PU05: sends to review an invoice whose issuer differs from the CNPJ in the key', () => {
      const lookup = found({ cnpj: Cnpj.create(OTHER_CNPJ) });

      expect(policy().decide(input({ lookup }))).toEqual({
        outcome: 'UNDER_REVIEW',
        reason: ReviewReason.ISSUER_MISMATCH,
        invoice: { amount: Money.fromCents(15_990), issuedAt: issuedBeforeSubmission(DAY) },
      });
    });

    it('FR-PU06 FR-PU07: rejects an old invoice of an unregistered CNPJ instead of reviewing it', () => {
      const lookup = found({ issuedAt: issuedBeforeSubmission(31 * DAY) });

      expect(policy().decide(input({ lookup, store: null })).outcome).toBe('REJECTED');
    });

    it('FR-PU06 FR-PU07: rejects a mismatched CPF of an unregistered CNPJ instead of reviewing it', () => {
      const lookup = found({ buyerCpf: '11144477735' });

      expect(policy().decide(input({ lookup, store: null }))).toEqual({
        outcome: 'REJECTED',
        reason: RejectionReason.CPF_MISMATCH,
      });
    });
  });

  describe('invoice not found', () => {
    const notFound: InvoiceLookup = { status: 'not-found' };
    const day: CalendarDay = { year: 2026, month: 12, day: 10 };
    // The 10th ends at the latest at 24:00 UTC-5, 05:00 UTC on the 11th; 24h later is the limit.
    const limit = new Date('2026-12-12T05:00:00.000Z');

    it('FR-PU08b: rejects a bare key that SEFAZ does not know, since nothing gives its issue day', () => {
      const reference = InvoiceReference.fromKey(InvoiceKey.parse(buildKey({ emission: '9' })));

      expect(policy().decide(input({ reference, lookup: notFound }))).toEqual({
        outcome: 'REJECTED',
        reason: RejectionReason.INVOICE_NOT_FOUND,
      });
    });

    it('FR-PU08b: delays a contingency invoice 1 ms before 24h after the end of its issue day', () => {
      const decision = policy().decide(
        input({
          reference: contingencyReference(day),
          lookup: notFound,
          now: new Date(limit.getTime() - MS),
        }),
      );

      expect(decision).toEqual({
        outcome: 'VALIDATION_DELAYED',
        reason: DelayReason.CONTINGENCY_INVOICE_NOT_YET_AVAILABLE,
      });
    });

    it('FR-PU08b: rejects a contingency invoice still missing 24h after the end of its issue day', () => {
      const decision = policy().decide(
        input({ reference: contingencyReference(day), lookup: notFound, now: limit }),
      );

      expect(decision).toEqual({
        outcome: 'REJECTED',
        reason: RejectionReason.INVOICE_NOT_FOUND,
      });
    });

    it('FR-PU08b: re-evaluates on every reprocessing, so a delayed invoice is rejected later', () => {
      const reference = contingencyReference(day);
      const decisions = [SUBMITTED_AT, new Date('2026-12-11T15:00:00.000Z'), limit].map(
        (now) => policy().decide(input({ reference, lookup: notFound, now })).outcome,
      );

      expect(decisions).toEqual(['VALIDATION_DELAYED', 'VALIDATION_DELAYED', 'REJECTED']);
    });

    it('FR-PU08b: delays an issue day that had started in UTC-2 by the submission', () => {
      const decision = policy().decide(
        input({
          reference: contingencyReference(day),
          lookup: notFound,
          submittedAt: new Date('2026-12-10T02:00:00.000Z'),
          now: new Date('2026-12-10T02:00:00.000Z'),
        }),
      );

      expect(decision.outcome).toBe('VALIDATION_DELAYED');
    });

    it('FR-PU08b: rejects an issue day that had not started anywhere in Brazil by the submission', () => {
      const decision = policy().decide(
        input({
          reference: contingencyReference(day),
          lookup: notFound,
          submittedAt: new Date('2026-12-10T01:59:59.999Z'),
          now: new Date('2026-12-10T01:59:59.999Z'),
        }),
      );

      expect(decision).toEqual({
        outcome: 'REJECTED',
        reason: RejectionReason.INVOICE_NOT_FOUND,
      });
    });

    it('FR-PU08b: a contingency invoice that shows up within the 24h is decided on its data', () => {
      const decision = policy().decide(
        input({ reference: contingencyReference(day), lookup: found(), now: limit }),
      );

      expect(decision.outcome).toBe('APPROVED');
    });
  });

  describe('SEFAZ unavailable', () => {
    const unavailable: InvoiceLookup = { status: 'unavailable' };

    it('FR-PU08: delays the validation 1 ms before the retry window ends', () => {
      const now = new Date(SUBMITTED_AT.getTime() + 48 * HOUR - MS);

      expect(policy().decide(input({ lookup: unavailable, now }))).toEqual({
        outcome: 'VALIDATION_DELAYED',
        reason: DelayReason.SEFAZ_UNAVAILABLE,
      });
    });

    it('FR-PU08: sends the purchase to review once the retry window has passed', () => {
      const now = new Date(SUBMITTED_AT.getTime() + 48 * HOUR);

      expect(policy().decide(input({ lookup: unavailable, now }))).toEqual({
        outcome: 'UNDER_REVIEW',
        reason: ReviewReason.VALIDATION_WINDOW_EXPIRED,
        invoice: null,
      });
    });

    it('NFR-PU06: uses the configured retry window', () => {
      const short = new ValidationPolicy({ retryWindowMs: 4_000 });
      const at = (offset: number) =>
        short.decide(input({ lookup: unavailable, now: new Date(SUBMITTED_AT.getTime() + offset) }))
          .outcome;

      expect(at(3_999)).toBe('VALIDATION_DELAYED');
      expect(at(4_000)).toBe('UNDER_REVIEW');
    });
  });
});
