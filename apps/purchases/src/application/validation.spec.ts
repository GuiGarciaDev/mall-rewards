import { FixedClock } from '@mall/testing';
import {
  InMemoryCustomerDirectory,
  InMemoryInvoiceValidator,
  InMemoryPurchaseRepository,
  InMemoryStoreRepository,
} from '../../test/fakes';
import { buildKey, OTHER_CNPJ, STORE_CNPJ } from '../../test/invoice-keys';
import { Cnpj } from '../domain/cnpj';
import { InvoiceKey } from '../domain/invoice-key';
import { InvoiceReference } from '../domain/invoice-reference';
import type { InvoiceLookup } from '../domain/validation-policy';
import { Money } from '../domain/money';
import { Purchase, PurchaseStatus } from '../domain/purchase';
import { Store } from '../domain/store';
import { RejectionReason, ValidationPolicy } from '../domain/validation-policy';
import { CustomerNotKnownYetError } from './errors';
import { ValidateSubmission } from './validation';

const HOUR = 60 * 60 * 1000;
const SUBMITTED_AT = new Date('2026-12-10T15:00:00.000Z');
const ISSUED_AT = new Date('2026-12-09T15:00:00.000Z');
const PURCHASE_ID = '00000000-0000-4000-8000-0000000000a1';
const CUSTOMER_ID = '00000000-0000-4000-8000-0000000000c1';
const STORE_ID = '00000000-0000-4000-8000-0000000000d1';
const CPF = '52998224725';
const RETRY_INTERVAL_MS = 15 * 60 * 1000;
const message = (id = 'message-1') => ({ consumer: 'purchases.validation', messageId: id });

async function setup(
  options: {
    customer?: { cpf: string | null } | null;
    store?: 'active' | 'inactive' | null;
    reference?: InvoiceReference;
    submittedAt?: Date;
  } = {},
) {
  const key = InvoiceKey.parse(buildKey());
  const purchases = new InMemoryPurchaseRepository();
  const stores = new InMemoryStoreRepository();
  const customers = new InMemoryCustomerDirectory();
  const validator = new CountingInvoiceValidator();
  const submittedAt = options.submittedAt ?? SUBMITTED_AT;
  const clock = new FixedClock(submittedAt);
  const customer = options.customer === undefined ? { cpf: CPF } : options.customer;
  if (customer !== null) {
    await customers.register({ id: CUSTOMER_ID, cpf: customer.cpf });
  }
  const storeState = options.store === undefined ? 'active' : options.store;
  if (storeState !== null) {
    const store = Store.register({
      id: STORE_ID,
      name: 'Demo Store',
      cnpj: Cnpj.create(STORE_CNPJ),
      category: 'FOOD',
      now: SUBMITTED_AT,
    });
    store.change({ active: storeState === 'active' }, SUBMITTED_AT);
    await stores.add(store, []);
  }
  await purchases.submit(
    Purchase.submit({
      id: PURCHASE_ID,
      customerId: CUSTOMER_ID,
      reference: options.reference ?? InvoiceReference.fromKey(key),
      now: submittedAt,
    }),
    [],
    { day: '2026-12-10', limit: 10 },
  );
  const validate = new ValidateSubmission(
    purchases,
    stores,
    customers,
    validator,
    new ValidationPolicy({ retryWindowMs: 48 * HOUR }),
    { retryIntervalMs: RETRY_INTERVAL_MS },
    clock,
  );
  const run = (id?: string) => validate.execute({ purchaseId: PURCHASE_ID, message: message(id) });
  const registerInvoice = (overrides: { cnpj?: string; buyerCpf?: string | null } = {}) => {
    validator.register(key, {
      cnpj: Cnpj.create(overrides.cnpj ?? STORE_CNPJ),
      issuedAt: ISSUED_AT,
      total: Money.fromCents(15_990),
      buyerCpf: overrides.buyerCpf ?? null,
    });
  };
  const stored = async () => (await purchases.findById(PURCHASE_ID))?.toProps();
  return { purchases, validator, clock, run, registerInvoice, stored };
}

/** Counts the lookups, and can run something while SEFAZ is being asked. */
class CountingInvoiceValidator extends InMemoryInvoiceValidator {
  lookups = 0;
  duringLookup: () => Promise<void> = () => Promise.resolve();

  override async lookup(invoiceKey: InvoiceKey): Promise<InvoiceLookup> {
    this.lookups += 1;
    await this.duringLookup();
    return super.lookup(invoiceKey);
  }
}

describe('ValidateSubmission', () => {
  it('FR-PU05 FR-PU14: approves a valid invoice and publishes PurchaseApproved', async () => {
    const { purchases, run, registerInvoice, stored } = await setup();
    registerInvoice({ buyerCpf: CPF });

    await expect(run()).resolves.toBe(PurchaseStatus.APPROVED);

    expect(await stored()).toMatchObject({
      status: PurchaseStatus.APPROVED,
      storeId: STORE_ID,
      amount: Money.fromCents(15_990),
      issuedAt: ISSUED_AT,
    });
    expect(purchases.sent).toEqual([
      {
        kind: 'event',
        type: 'PurchaseApproved',
        payload: {
          purchaseId: PURCHASE_ID,
          customerId: CUSTOMER_ID,
          storeId: STORE_ID,
          category: 'FOOD',
          amountCents: 15_990,
          approvedAt: SUBMITTED_AT.toISOString(),
        },
      },
    ]);
  });

  it("FR-PU06 FR-PU14: rejects an invoice of another buyer's CPF and publishes PurchaseRejected", async () => {
    const { purchases, run, registerInvoice, stored } = await setup();
    registerInvoice({ buyerCpf: '11144477735' });

    await expect(run()).resolves.toBe(PurchaseStatus.REJECTED);

    expect(await stored()).toMatchObject({ statusReason: 'CPF_MISMATCH' });
    expect(purchases.sent).toEqual([
      {
        kind: 'event',
        type: 'PurchaseRejected',
        payload: {
          purchaseId: PURCHASE_ID,
          customerId: CUSTOMER_ID,
          reason: 'CPF_MISMATCH',
          rejectedAt: SUBMITTED_AT.toISOString(),
        },
      },
    ]);
  });

  it('FR-PU06: a customer without a CPF never matches an invoice that names a buyer', async () => {
    const { run, registerInvoice, stored } = await setup({ customer: { cpf: null } });
    registerInvoice({ buyerCpf: CPF });

    await expect(run()).resolves.toBe(PurchaseStatus.REJECTED);
    expect(await stored()).toMatchObject({ statusReason: 'CPF_MISMATCH' });
  });

  it('FR-PU07: sends an invoice of an unregistered store to review, without events', async () => {
    const { purchases, run, registerInvoice, stored } = await setup({ store: null });
    registerInvoice();

    await expect(run()).resolves.toBe(PurchaseStatus.UNDER_REVIEW);

    expect(await stored()).toMatchObject({
      statusReason: 'STORE_NOT_REGISTERED',
      amount: Money.fromCents(15_990),
    });
    expect(purchases.sent).toEqual([]);
  });

  it('FR-PU05: an inactive store sends the invoice to review', async () => {
    const { run, registerInvoice, stored } = await setup({ store: 'inactive' });
    registerInvoice();

    await run();

    expect(await stored()).toMatchObject({
      status: PurchaseStatus.UNDER_REVIEW,
      statusReason: 'STORE_INACTIVE',
    });
  });

  it('FR-PU08 NFR-PU06: SEFAZ away delays the validation and schedules the next try', async () => {
    const { purchases, validator, run, stored } = await setup();
    validator.setAvailable(false);

    await expect(run()).resolves.toBe(PurchaseStatus.VALIDATION_DELAYED);

    expect(await stored()).toMatchObject({ statusReason: 'SEFAZ_UNAVAILABLE' });
    expect(purchases.sent).toEqual([
      { purchaseId: PURCHASE_ID, kind: 'retry', afterMs: RETRY_INTERVAL_MS },
    ]);
  });

  it('FR-PU08: SEFAZ back on a later try approves the delayed purchase', async () => {
    const { validator, clock, run, registerInvoice, stored } = await setup();
    validator.setAvailable(false);
    await run('first');
    validator.setAvailable(true);
    registerInvoice();
    clock.advanceBy(RETRY_INTERVAL_MS);

    await expect(run('second')).resolves.toBe(PurchaseStatus.APPROVED);
    expect(await stored()).toMatchObject({ status: PurchaseStatus.APPROVED });
  });

  it('FR-PU08: at the end of the window the purchase goes to review and its message to the DLQ', async () => {
    const { purchases, validator, clock, run, stored } = await setup();
    validator.setAvailable(false);
    clock.advanceBy(48 * HOUR);

    await expect(run()).resolves.toBe(PurchaseStatus.UNDER_REVIEW);

    expect(await stored()).toMatchObject({ statusReason: 'VALIDATION_WINDOW_EXPIRED' });
    expect(purchases.sent).toEqual([
      { purchaseId: PURCHASE_ID, kind: 'dead-letter', reason: 'VALIDATION_WINDOW_EXPIRED' },
    ]);
  });

  it('FR-PU08b: an unknown invoice is rejected as not found', async () => {
    const { run, stored } = await setup();

    await expect(run()).resolves.toBe(PurchaseStatus.REJECTED);
    expect(await stored()).toMatchObject({ statusReason: 'INVOICE_NOT_FOUND' });
  });

  it('FR-PU04: an unknown customer is retried later, with nothing changed', async () => {
    const { purchases, registerInvoice, run, stored } = await setup({ customer: null });
    registerInvoice();

    await expect(run()).rejects.toThrow(new CustomerNotKnownYetError(CUSTOMER_ID));
    expect(await stored()).toMatchObject({ status: PurchaseStatus.PENDING });
    expect(purchases.sent).toEqual([]);
  });

  it('NFR-G07: the same message twice has a single effect', async () => {
    const { purchases, validator, run } = await setup();
    validator.setAvailable(false);

    await run('same');
    await expect(run('same')).resolves.toBe('UNCHANGED');

    expect(purchases.sent).toHaveLength(1);
  });

  it('FR-PU04: a message for a decided or missing purchase changes nothing', async () => {
    const { purchases, registerInvoice, run } = await setup();
    registerInvoice();
    await run('first');

    await expect(run('second')).resolves.toBe('UNCHANGED');
    expect(purchases.sent).toHaveLength(1);
  });

  it('FR-PU04: a message for a decided purchase does not ask SEFAZ again', async () => {
    const { validator, registerInvoice, run } = await setup();
    registerInvoice();
    await run('first');

    await run('second');

    expect(validator.lookups).toBe(1);
  });

  it('FR-PU04: a purchase decided while SEFAZ was being asked keeps that decision', async () => {
    const { purchases, validator, clock, registerInvoice, run, stored } = await setup();
    registerInvoice();
    validator.duringLookup = async () => {
      await purchases.change(PURCHASE_ID, (purchase) => {
        purchase.applyValidation(
          { outcome: 'REJECTED', reason: RejectionReason.INVOICE_NOT_FOUND },
          clock.now(),
        );
        return { result: purchase.status };
      });
    };

    await expect(run()).resolves.toBe('UNCHANGED');

    expect(await stored()).toMatchObject({
      status: PurchaseStatus.REJECTED,
      statusReason: RejectionReason.INVOICE_NOT_FOUND,
    });
    expect(purchases.sent).toEqual([]);
  });

  describe('reprocessing from the DLQ (FR-PU15)', () => {
    async function expired() {
      const context = await setup();
      context.validator.setAvailable(false);
      context.clock.advanceBy(48 * HOUR);
      await context.run('expired');
      context.purchases.sent.length = 0;
      return context;
    }

    it('FR-PU15: SEFAZ back approves the purchase out of review', async () => {
      const { purchases, validator, run, registerInvoice, stored } = await expired();
      validator.setAvailable(true);
      registerInvoice();

      await expect(run('reprocessed')).resolves.toBe(PurchaseStatus.APPROVED);
      expect(await stored()).toMatchObject({ status: PurchaseStatus.APPROVED, storeId: STORE_ID });
      expect(purchases.sent).toMatchObject([{ kind: 'event', type: 'PurchaseApproved' }]);
    });

    it('FR-PU15: SEFAZ still away sends the message back to the DLQ, the purchase stays in review', async () => {
      const { purchases, run, stored } = await expired();

      await expect(run('reprocessed')).resolves.toBe('UNCHANGED');
      expect(await stored()).toMatchObject({
        status: PurchaseStatus.UNDER_REVIEW,
        statusReason: 'VALIDATION_WINDOW_EXPIRED',
      });
      expect(purchases.sent).toEqual([
        { purchaseId: PURCHASE_ID, kind: 'dead-letter', reason: 'VALIDATION_WINDOW_EXPIRED' },
      ]);
    });

    it('FR-PU15: SEFAZ back with a rejection rejects the purchase out of review', async () => {
      const { purchases, validator, run, registerInvoice, stored } = await expired();
      validator.setAvailable(true);
      registerInvoice({ buyerCpf: '11144477735' });

      await expect(run('reprocessed')).resolves.toBe(PurchaseStatus.REJECTED);
      expect(await stored()).toMatchObject({
        status: PurchaseStatus.REJECTED,
        statusReason: 'CPF_MISMATCH',
      });
      expect(purchases.sent).toMatchObject([
        { kind: 'event', type: 'PurchaseRejected', payload: { reason: 'CPF_MISMATCH' } },
      ]);
    });

    it('FR-PU15 FR-PU08b: a contingency invoice still within its 24h goes back to the DLQ', async () => {
      // Issued on the 11th and submitted as that day began in UTC-2: its 24h end at 05:00Z on the
      // 13th, past the 48h window that ends at 02:00Z.
      const context = await setup({
        submittedAt: new Date('2026-12-11T02:00:00.000Z'),
        reference: InvoiceReference.restore(InvoiceKey.parse(buildKey({ emission: '9' })), {
          year: 2026,
          month: 12,
          day: 11,
        }),
      });
      context.validator.setAvailable(false);
      context.clock.advanceBy(48 * HOUR);
      await context.run('expired');
      context.purchases.sent.length = 0;
      context.validator.setAvailable(true);

      await expect(context.run('reprocessed')).resolves.toBe('UNCHANGED');
      expect(await context.stored()).toMatchObject({
        status: PurchaseStatus.UNDER_REVIEW,
        statusReason: 'VALIDATION_WINDOW_EXPIRED',
      });
      expect(context.purchases.sent).toEqual([
        { purchaseId: PURCHASE_ID, kind: 'dead-letter', reason: 'VALIDATION_WINDOW_EXPIRED' },
      ]);
    });

    it('FR-PU15: an answer that needs a reviewer leaves the purchase to the reviewer', async () => {
      const { purchases, validator, run, registerInvoice, stored } = await expired();
      validator.setAvailable(true);
      registerInvoice({ cnpj: OTHER_CNPJ });

      await expect(run('reprocessed')).resolves.toBe('UNCHANGED');
      expect(await stored()).toMatchObject({ status: PurchaseStatus.UNDER_REVIEW });
      expect(purchases.sent).toEqual([]);
    });
  });
});
