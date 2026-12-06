import type { INestApplication } from '@nestjs/common';
import {
  contractOf,
  createEnvelope,
  type Envelope,
  EVENTS_EXCHANGE,
  UserRegistered,
} from '@mall/contracts';
import { deadLetterQueueOf } from '@mall/messaging';
import {
  eventually,
  FAKE_SEFAZ_START_TIMEOUT_MS,
  FixedClock,
  metricSample,
  startFakeSefaz,
  type StartedFakeSefaz,
  startRabbitMq,
} from '@mall/testing';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { StartedRabbitMQContainer } from '@testcontainers/rabbitmq';
import amqp, { type Channel, type ChannelModel } from 'amqplib';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { PrismaClient } from '../src/infra/prisma/generated/client';
import { VALIDATION_QUEUE } from '../src/infra/messaging/topology';
import {
  DEFAULT_SEFAZ_SETTINGS,
  HttpFakeSefazValidator,
} from '../src/infra/sefaz/http-fake-sefaz.validator';
import { buildKey, OTHER_CNPJ, STORE_CNPJ } from './invoice-keys';
import {
  createTokenFactory,
  queryRows,
  startApp,
  startDatabase,
  testConfig,
  type TokenFactory,
  truncateAll,
} from './support';

const CPF = '52998224725';
const ADMIN = '00000000-0000-4000-8000-0000000000e1';
const EVENTS_QUEUE = 'test.purchases-events';
const RETRY_INTERVAL_MS = 1_000;
const RETRY_WINDOW_MS = 4_000;
const DAY_MS = 24 * 60 * 60 * 1000;

describe('purchase validation through the broker and fake-sefaz', () => {
  let database: { container: StartedPostgreSqlContainer; url: string; prisma: PrismaClient };
  let rabbit: StartedRabbitMQContainer;
  let sefaz: StartedFakeSefaz;
  let broker: ChannelModel;
  let channel: Channel;
  let tokens: TokenFactory;
  let app: INestApplication;
  let received: Envelope[];
  /** Read by the SEFAZ adapter on every request: a test sets `x-fake-scenario` here. */
  const sefazHeaders: Record<string, string> = {};
  // Starts at the real time, so the seed invoices of fake-sefaz are recent. Frozen, so the
  // validation window ends only when a test moves it, and each test starts at the same time.
  const START = new Date();
  const clock = new FixedClock(START);
  let customer: { id: string; auth: string };
  let adminAuth: string;

  const http = () => request(app.getHttpServer());
  const submit = (invoice: string) =>
    http().post('/purchases').set('Authorization', customer.auth).send({ invoice });
  const asAdmin = (call: request.Test) => call.set('Authorization', adminAuth);

  /** Validations that moved a purchase to this status, from the service's own /metrics (NFR-G17). */
  async function validatedAs(outcome: string): Promise<number> {
    const { text } = await http().get('/metrics');
    return metricSample(text, 'purchases_validations_total', { outcome }) ?? 0;
  }

  async function seedKey(scenario: string): Promise<string> {
    const invoices = (await (await fetch(`${sefaz.url}/_admin/invoices`)).json()) as {
      accessKey: string;
      scenario: string;
    }[];
    return invoices.find((invoice) => invoice.scenario === scenario)?.accessKey ?? '';
  }

  async function statusOf(purchaseId: string): Promise<{ status: string; status_reason: string }> {
    const [row] = await queryRows<{ status: string; status_reason: string }>(
      database.url,
      'SELECT status, status_reason FROM purchases WHERE id = $1',
      [purchaseId],
    );
    return row ?? { status: 'MISSING', status_reason: '' };
  }

  async function reaches(purchaseId: string, status: string, timeoutMs = 15_000) {
    return eventually(
      async () => {
        const current = await statusOf(purchaseId);
        expect(current.status).toBe(status);
        return current;
      },
      { timeoutMs, intervalMs: 100 },
    );
  }

  /** Every event published so far, each checked against its contract (NFR-G03). */
  async function events(type: string): Promise<Envelope[]> {
    for (;;) {
      const message = await channel.get(EVENTS_QUEUE, { noAck: true });
      if (message === false) {
        return received.filter((event) => event.eventType === type);
      }
      const body = JSON.parse(message.content.toString()) as Envelope;
      received.push(contractOf(body.eventType)?.envelope.parse(body) ?? body);
    }
  }

  async function registerCustomer(cpf: string | null): Promise<{ id: string; auth: string }> {
    const id = randomUUID();
    const envelope = createEnvelope(
      UserRegistered,
      { userId: id, role: 'CUSTOMER', cpf, registeredAt: clock.now().toISOString() },
      { eventId: randomUUID(), occurredAt: clock.now(), correlationId: 'test' },
    );
    channel.publish(EVENTS_EXCHANGE, UserRegistered.type, Buffer.from(JSON.stringify(envelope)), {
      messageId: envelope.eventId,
      type: UserRegistered.type,
    });
    await eventually(async () => {
      await expect(
        queryRows(database.url, 'SELECT cpf FROM customers WHERE id = $1', [id]),
      ).resolves.toEqual([{ cpf }]);
    });
    return { id, auth: `Bearer ${await tokens.sign(id)}` };
  }

  async function registerStore(cnpj: string): Promise<string> {
    const response = await asAdmin(
      http().post('/purchases/admin/stores').send({ name: 'Store', cnpj, category: 'FOOD' }),
    );
    return String(response.body.id);
  }

  beforeAll(async () => {
    [database, rabbit, sefaz, tokens] = await Promise.all([
      startDatabase(),
      startRabbitMq(),
      startFakeSefaz({ FAKE_SEFAZ_SLOW_MS: '5000' }),
      createTokenFactory(),
    ]);
    broker = await amqp.connect(rabbit.getAmqpUrl());
    channel = await broker.createChannel();
    await channel.assertExchange(EVENTS_EXCHANGE, 'topic', { durable: true });
    await channel.assertQueue(EVENTS_QUEUE);
    await channel.bindQueue(EVENTS_QUEUE, EVENTS_EXCHANGE, '#');
    adminAuth = `Bearer ${await tokens.sign(ADMIN, 'ADMIN')}`;
    app = await startApp(
      testConfig({
        PURCHASES_DATABASE_URL: database.url,
        PURCHASES_RABBITMQ_URL: rabbit.getAmqpUrl(),
        SEFAZ_URL: sefaz.url,
        VALIDATION_RETRY_INTERVAL_MS: String(RETRY_INTERVAL_MS),
        VALIDATION_RETRY_WINDOW_MS: String(RETRY_WINDOW_MS),
      }),
      {
        clock,
        accessTokenKeys: tokens.keys,
        invoiceValidator: new HttpFakeSefazValidator(
          {
            ...DEFAULT_SEFAZ_SETTINGS,
            baseUrl: sefaz.url,
            backoffBaseMs: 20,
            circuitBreaker: { failureThreshold: 1_000, openDurationMs: 1_000 },
            headers: sefazHeaders,
          },
          clock,
        ),
      },
    );
  }, FAKE_SEFAZ_START_TIMEOUT_MS);

  afterAll(async () => {
    await app.close();
    await broker.close();
    await database.prisma.$disconnect();
    await Promise.all([database.container.stop(), rabbit.stop(), sefaz.container.stop()]);
  });

  beforeEach(async () => {
    await truncateAll(database.url);
    await fetch(`${sefaz.url}/_admin/reset`, { method: 'POST' });
    await channel.purgeQueue(EVENTS_QUEUE);
    await channel.purgeQueue(deadLetterQueueOf(VALIDATION_QUEUE));
    delete sefazHeaders['x-fake-scenario'];
    clock.set(START);
    received = [];
    customer = await registerCustomer(CPF);
  });

  it('FR-ID12 FR-PU04 FR-PU05 FR-PU14 NFR-G17: a valid invoice is approved and PurchaseApproved published', async () => {
    const storeId = await registerStore(STORE_CNPJ);
    const approvedBefore = await validatedAs('APPROVED');

    const { body } = await submit(await seedKey('approved-with-customer-cpf'));

    await reaches(String(body.id), 'APPROVED');
    const [approved] = await eventually(async () => {
      const found = await events('PurchaseApproved');
      expect(found).toHaveLength(1);
      return found;
    });
    expect(approved?.payload).toEqual({
      purchaseId: body.id,
      customerId: customer.id,
      storeId,
      category: 'FOOD',
      amountCents: 8_950,
      approvedAt: clock.now().toISOString(),
    });
    expect(await events('ValidatePurchase')).toHaveLength(1);
    expect(await events('StoreRegistered')).toHaveLength(1);
    await eventually(async () => {
      expect(await validatedAs('APPROVED')).toBe(approvedBefore + 1);
    });
  });

  it('FR-PU06 FR-PU14 NFR-G17: an invoice of another CPF is rejected and PurchaseRejected published', async () => {
    await registerStore(STORE_CNPJ);
    const rejectedBefore = await validatedAs('REJECTED');

    const { body } = await submit(await seedKey('cpf-mismatch'));

    await expect(reaches(String(body.id), 'REJECTED')).resolves.toMatchObject({
      status_reason: 'CPF_MISMATCH',
    });
    await eventually(async () => {
      expect(await events('PurchaseRejected')).toMatchObject([
        { payload: { purchaseId: body.id, reason: 'CPF_MISMATCH' } },
      ]);
    });
    await eventually(async () => {
      expect(await validatedAs('REJECTED')).toBe(rejectedBefore + 1);
    });
  });

  it('NFR-PU04: with SEFAZ taking 5 s, the submission answers in under 1 s', async () => {
    sefazHeaders['x-fake-scenario'] = 'slow';
    const startedAt = performance.now();

    const response = await submit(await seedKey('approved'));

    expect(performance.now() - startedAt).toBeLessThan(1_000);
    expect(response.status).toBe(202);
    expect(response.body).toMatchObject({ status: 'PENDING' });
  });

  it('FR-PU08: SEFAZ failing delays the validation; SEFAZ back approves on the next cycle', async () => {
    await registerStore(STORE_CNPJ);
    sefazHeaders['x-fake-scenario'] = 'error';

    const { body } = await submit(await seedKey('approved'));
    await expect(reaches(String(body.id), 'VALIDATION_DELAYED')).resolves.toMatchObject({
      status_reason: 'SEFAZ_UNAVAILABLE',
    });
    delete sefazHeaders['x-fake-scenario'];

    await reaches(String(body.id), 'APPROVED');
  });

  it('FR-PU08 FR-PU15: past the window the purchase goes to review and its message to the DLQ; reprocessing approves it', async () => {
    await registerStore(STORE_CNPJ);
    sefazHeaders['x-fake-scenario'] = 'error';
    const { body } = await submit(await seedKey('approved'));
    await reaches(String(body.id), 'VALIDATION_DELAYED');

    clock.advanceBy(RETRY_WINDOW_MS);

    await expect(reaches(String(body.id), 'UNDER_REVIEW')).resolves.toMatchObject({
      status_reason: 'VALIDATION_WINDOW_EXPIRED',
    });
    await eventually(async () => {
      const dlq = await asAdmin(http().get('/purchases/admin/validation-dlq'));
      expect(dlq.body).toEqual({ messages: 1 });
    });
    const deadLetter = await channel.get(deadLetterQueueOf(VALIDATION_QUEUE), { noAck: false });
    expect(deadLetter).not.toBe(false);
    const { content, properties } = deadLetter as amqp.GetMessage;
    channel.nack(deadLetter as amqp.GetMessage, false, true);
    expect(JSON.parse(content.toString())).toMatchObject({
      eventType: 'ValidatePurchase',
      payload: { purchaseId: body.id },
    });
    expect(properties.headers).toMatchObject({
      'x-dead-letter-reason': 'VALIDATION_WINDOW_EXPIRED',
    });

    delete sefazHeaders['x-fake-scenario'];
    const reprocessed = await asAdmin(
      http().post('/purchases/admin/validation-dlq/reprocess').send({}),
    );

    expect(reprocessed.body).toEqual({ reprocessed: 1 });
    await reaches(String(body.id), 'APPROVED');
    await eventually(async () => {
      expect((await asAdmin(http().get('/purchases/admin/validation-dlq'))).body).toEqual({
        messages: 0,
      });
    });
  });

  it('FR-PU15: reprocessing while SEFAZ is still away sends the message back to the DLQ', async () => {
    sefazHeaders['x-fake-scenario'] = 'error';
    const { body } = await submit(await seedKey('approved'));
    await reaches(String(body.id), 'VALIDATION_DELAYED');
    clock.advanceBy(RETRY_WINDOW_MS);
    await reaches(String(body.id), 'UNDER_REVIEW');
    await eventually(async () => {
      expect((await asAdmin(http().get('/purchases/admin/validation-dlq'))).body.messages).toBe(1);
    });

    const reprocessed = await asAdmin(
      http().post('/purchases/admin/validation-dlq/reprocess').send({ limit: 10 }),
    );

    // The DLQ was empty once the call answered, so the message seen there now came back.
    expect(reprocessed.body).toEqual({ reprocessed: 1 });
    await eventually(async () => {
      expect((await asAdmin(http().get('/purchases/admin/validation-dlq'))).body.messages).toBe(1);
    });
    await expect(statusOf(String(body.id))).resolves.toMatchObject({ status: 'UNDER_REVIEW' });
  });

  it('FR-PU07 FR-PU09: an unregistered store goes to review and an admin approves it', async () => {
    const { body } = await submit(await seedKey('unregistered-store'));
    await expect(reaches(String(body.id), 'UNDER_REVIEW')).resolves.toMatchObject({
      status_reason: 'STORE_NOT_REGISTERED',
    });
    const storeId = await registerStore(OTHER_CNPJ);

    const approved = await asAdmin(
      http()
        .post(`/purchases/admin/purchases/${String(body.id)}/review`)
        .send({ decision: 'APPROVE', reason: 'Store joined the mall' }),
    );

    expect(approved.body).toMatchObject({ status: 'APPROVED', storeId, amountCents: 12_000 });
    await eventually(async () => {
      expect(await events('PurchaseApproved')).toMatchObject([
        { payload: { purchaseId: body.id, storeId, amountCents: 12_000 } },
      ]);
    });
  });

  describe('FR-PU08b: an invoice issued in contingency', () => {
    const contingencyReference = (number: number) => {
      const issuedOn = new Date(clock.now().getTime() - DAY_MS);
      const yymm = issuedOn.toISOString().slice(2, 7).replace('-', '');
      const key = buildKey({ emission: '9', yymm, number: String(number).padStart(9, '0') });
      const day = String(issuedOn.getUTCDate()).padStart(2, '0');
      return {
        key,
        issuedAt: new Date(
          Date.UTC(issuedOn.getUTCFullYear(), issuedOn.getUTCMonth(), issuedOn.getUTCDate(), 15),
        ),
        qrCode: `https://www.nfce.fazenda.sp.gov.br/qrcode?p=${key}|2|1|${day}|10.00|${'ab'.repeat(28)}|1|SIGNATURE`,
      };
    };

    it('FR-PU08b: not found yet waits; once SEFAZ has it, the next cycle approves it', async () => {
      await registerStore(STORE_CNPJ);
      const reference = contingencyReference(900_001);

      const { body } = await submit(reference.qrCode);
      await expect(reaches(String(body.id), 'VALIDATION_DELAYED')).resolves.toMatchObject({
        status_reason: 'CONTINGENCY_INVOICE_NOT_YET_AVAILABLE',
      });
      const registered = await fetch(`${sefaz.url}/_admin/invoices`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          accessKey: reference.key,
          issuedAt: reference.issuedAt.toISOString(),
          totalAmount: '10.00',
          cpf: null,
        }),
      });
      expect(registered.status).toBe(201);

      await reaches(String(body.id), 'APPROVED');
    });

    it('FR-PU08b: still not found 24 h after the end of its day, it is rejected', async () => {
      const reference = contingencyReference(900_002);
      const { body } = await submit(reference.qrCode);
      await reaches(String(body.id), 'VALIDATION_DELAYED');

      clock.advanceBy(3 * DAY_MS);

      await expect(reaches(String(body.id), 'REJECTED')).resolves.toMatchObject({
        status_reason: 'INVOICE_NOT_FOUND',
      });
    });
  });
});
