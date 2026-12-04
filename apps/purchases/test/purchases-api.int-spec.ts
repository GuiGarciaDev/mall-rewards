import type { INestApplication } from '@nestjs/common';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import request from 'supertest';
import type { PrismaClient } from '../src/infra/prisma/generated/client';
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

const ANA = '00000000-0000-4000-8000-0000000000c1';
const BRUNO = '00000000-0000-4000-8000-0000000000c2';
const ADMIN = '00000000-0000-4000-8000-0000000000e1';
const keyNumber = (n: number) => buildKey({ number: String(n).padStart(9, '0') });

describe('purchases HTTP API', () => {
  let database: { container: StartedPostgreSqlContainer; url: string; prisma: PrismaClient };
  let tokens: TokenFactory;
  let app: INestApplication;
  const auth: Record<string, string> = {};

  const bearer = (user: string) => auth[user] ?? '';
  const http = () => request(app.getHttpServer());
  const submit = (as: string, invoice: string) =>
    http().post('/purchases').set('Authorization', bearer(as)).send({ invoice });
  const asAdmin = (call: request.Test) => call.set('Authorization', bearer(ADMIN));
  const outboxTypes = async () =>
    (
      await queryRows<{ message_type: string }>(
        database.url,
        'SELECT message_type FROM outbox_messages ORDER BY sequence',
      )
    ).map((row) => row.message_type);

  async function putInReview(purchaseId: string, reason: string, amountCents: number | null) {
    await queryRows(
      database.url,
      `UPDATE purchases SET status = 'UNDER_REVIEW', status_reason = $2, amount_cents = $3
       WHERE id = $1`,
      [purchaseId, reason, amountCents],
    );
  }

  beforeAll(async () => {
    [database, tokens] = await Promise.all([startDatabase(), createTokenFactory()]);
    auth[ANA] = `Bearer ${await tokens.sign(ANA)}`;
    auth[BRUNO] = `Bearer ${await tokens.sign(BRUNO)}`;
    auth[ADMIN] = `Bearer ${await tokens.sign(ADMIN, 'ADMIN')}`;
    app = await startApp(testConfig({ PURCHASES_DATABASE_URL: database.url }), {
      accessTokenKeys: tokens.keys,
    });
  });

  afterAll(async () => {
    await app.close();
    await database.prisma.$disconnect();
    await database.container.stop();
  });

  beforeEach(async () => {
    await truncateAll(database.url);
  });

  describe('submission', () => {
    it('FR-PU03 FR-PU04: answers 202 with the PENDING purchase and queues its validation', async () => {
      const response = await submit(ANA, keyNumber(1));

      expect(response.status).toBe(202);
      expect(response.body).toEqual({
        id: expect.stringMatching(/^[0-9a-f-]{36}$/) as unknown,
        customerId: ANA,
        invoiceKey: keyNumber(1),
        status: 'PENDING',
        statusReason: null,
        storeId: null,
        amountCents: null,
        issuedAt: null,
        review: null,
        submittedAt: expect.stringMatching(/Z$/) as unknown,
        updatedAt: expect.stringMatching(/Z$/) as unknown,
      });
      await expect(queryRows(database.url, 'SELECT id, status FROM purchases')).resolves.toEqual([
        { id: response.body.id, status: 'PENDING' },
      ]);
      await expect(outboxTypes()).resolves.toEqual(['ValidatePurchase']);
    });

    it('FR-PU11: the same key again from the customer answers 200 with the same purchase', async () => {
      const first = await submit(ANA, keyNumber(1));

      const again = await submit(ANA, keyNumber(1));

      expect(again.status).toBe(200);
      expect(again.body).toEqual(first.body);
      await expect(queryRows(database.url, 'SELECT id FROM purchases')).resolves.toHaveLength(1);
    });

    it('FR-PU11: the same key from another customer answers 409', async () => {
      await submit(ANA, keyNumber(1));

      const response = await submit(BRUNO, keyNumber(1));

      expect(response.status).toBe(409);
      expect(response.body).toMatchObject({
        status: 409,
        detail: 'This invoice was already submitted by another customer.',
      });
    });

    it('FR-PU11 NFR-PU03: simultaneous submissions of one key by two customers: one 202, one 409', async () => {
      const responses = await Promise.all([submit(ANA, keyNumber(1)), submit(BRUNO, keyNumber(1))]);

      expect(responses.map((response) => response.status).sort()).toEqual([202, 409]);
      await expect(queryRows(database.url, 'SELECT id FROM purchases')).resolves.toHaveLength(1);
    });

    it('FR-PU03: an invalid key answers 422 and stores nothing', async () => {
      const key = keyNumber(1);
      const response = await submit(
        ANA,
        `${key.slice(0, 43)}${String((Number(key[43]) + 1) % 10)}`,
      );

      expect(response.status).toBe(422);
      expect(response.body).toMatchObject({
        detail: expect.stringMatching(/access key/) as unknown,
      });
      await expect(queryRows(database.url, 'SELECT id FROM purchases')).resolves.toEqual([]);
    });

    it('FR-PU12: the 11th invoice of the day answers 429 with Retry-After', async () => {
      for (let n = 1; n <= 10; n += 1) {
        expect((await submit(ANA, keyNumber(n))).status).toBe(202);
      }

      const response = await submit(ANA, keyNumber(11));

      expect(response.status).toBe(429);
      expect(Number(response.headers['retry-after'])).toBeGreaterThan(0);
      expect(Number(response.headers['retry-after'])).toBeLessThanOrEqual(24 * 60 * 60);
      expect(response.body).toMatchObject({
        detail: 'The limit of 10 invoices a day was reached.',
      });
      expect((await submit(BRUNO, keyNumber(11))).status).toBe(202);
    });

    it('FR-PU12: simultaneous submissions past the limit create exactly ten', async () => {
      const responses = await Promise.all(
        Array.from({ length: 15 }, (_, index) => submit(ANA, keyNumber(index + 1))),
      );

      expect(responses.filter((response) => response.status === 202)).toHaveLength(10);
      expect(responses.filter((response) => response.status === 429)).toHaveLength(5);
    });
  });

  describe('customer queries and authorization', () => {
    it('FR-PU10: lists the customer purchases newest first, filtered and paged', async () => {
      for (const n of [1, 2, 3]) {
        await submit(ANA, keyNumber(n));
      }
      await submit(BRUNO, keyNumber(4));

      const page = await http()
        .get('/purchases?page=1&pageSize=2&status=PENDING')
        .set('Authorization', bearer(ANA));

      expect(page.status).toBe(200);
      expect(page.body).toMatchObject({ total: 3, page: 1, pageSize: 2 });
      expect(page.body.items.map((item: { invoiceKey: string }) => item.invoiceKey)).toEqual([
        keyNumber(3),
        keyNumber(2),
      ]);
    });

    it('FR-PU10: refuses an unknown status filter and a page size over 100', async () => {
      const responses = await Promise.all(
        ['/purchases?status=LOST', '/purchases?pageSize=101', '/purchases?page=0'].map((url) =>
          http().get(url).set('Authorization', bearer(ANA)),
        ),
      );

      expect(responses.map((response) => response.status)).toEqual([400, 400, 400]);
    });

    it("FR-PU10: shows the customer's purchase and answers 404 for another customer's", async () => {
      const { body } = await submit(ANA, keyNumber(1));

      const own = await http()
        .get(`/purchases/${String(body.id)}`)
        .set('Authorization', bearer(ANA));
      const other = await http()
        .get(`/purchases/${String(body.id)}`)
        .set('Authorization', bearer(BRUNO));

      expect(own.status).toBe(200);
      expect(own.body).toEqual(body);
      expect(other.status).toBe(404);
    });

    it('NFR-G21: a customer on an admin route gets 403, an admin submitting gets 403, no token 401', async () => {
      const responses = await Promise.all([
        http().get('/purchases/admin/stores').set('Authorization', bearer(ANA)),
        http().get('/purchases/admin/review-queue').set('Authorization', bearer(ANA)),
        submit(ADMIN, keyNumber(1)),
        http()
          .post('/purchases')
          .send({ invoice: keyNumber(1) }),
      ]);

      expect(responses.map((response) => response.status)).toEqual([403, 403, 403, 401]);
    });
  });

  describe('stores (admin)', () => {
    it('FR-PU01 FR-PU02: registers, edits and deactivates a store, each with its event', async () => {
      const created = await asAdmin(
        http().post('/purchases/admin/stores').send({
          name: 'Demo Store',
          cnpj: '11.222.333/0001-81',
          category: 'FASHION',
        }),
      );
      const edited = await asAdmin(
        http()
          .patch(`/purchases/admin/stores/${String(created.body.id)}`)
          .send({ name: 'Renamed', active: false }),
      );
      const listed = await asAdmin(http().get('/purchases/admin/stores'));

      expect(created.status).toBe(201);
      expect(created.body).toMatchObject({ cnpj: STORE_CNPJ, active: true, revision: 1 });
      expect(edited.status).toBe(200);
      expect(edited.body).toMatchObject({ name: 'Renamed', active: false, revision: 2 });
      expect(listed.body).toMatchObject({ total: 1, items: [edited.body] });
      await expect(outboxTypes()).resolves.toEqual(['StoreRegistered', 'StoreUpdated']);
    });

    it('FR-PU01: refuses a repeated CNPJ, an invalid CNPJ or category, and an unknown store', async () => {
      await asAdmin(
        http()
          .post('/purchases/admin/stores')
          .send({ name: 'Demo Store', cnpj: STORE_CNPJ, category: 'FASHION' }),
      );

      const responses = await Promise.all([
        asAdmin(
          http()
            .post('/purchases/admin/stores')
            .send({ name: 'Copy', cnpj: STORE_CNPJ, category: 'FASHION' }),
        ),
        asAdmin(
          http()
            .post('/purchases/admin/stores')
            .send({ name: 'Bad', cnpj: '11222333000182', category: 'FASHION' }),
        ),
        asAdmin(
          http()
            .post('/purchases/admin/stores')
            .send({ name: 'Pets', cnpj: OTHER_CNPJ, category: 'PETS' }),
        ),
        asAdmin(
          http().patch('/purchases/admin/stores/00000000-0000-4000-8000-0000000000ff').send({}),
        ),
      ]);

      expect(responses.map((response) => response.status)).toEqual([409, 422, 422, 404]);
      await expect(outboxTypes()).resolves.toEqual(['StoreRegistered']);
    });
  });

  describe('review (admin)', () => {
    it('FR-PU09 FR-PU14: approves a purchase in review once its store is registered', async () => {
      const { body } = await submit(ANA, keyNumber(1));
      const purchaseId = String(body.id);
      await putInReview(purchaseId, 'STORE_NOT_REGISTERED', 4_200);
      const review = () =>
        asAdmin(
          http()
            .post(`/purchases/admin/purchases/${purchaseId}/review`)
            .send({ decision: 'APPROVE', reason: 'Store joined the mall' }),
        );

      const queue = await asAdmin(http().get('/purchases/admin/review-queue'));
      const withoutStore = await review();
      await asAdmin(
        http()
          .post('/purchases/admin/stores')
          .send({ name: 'Demo Store', cnpj: STORE_CNPJ, category: 'BOOKS' }),
      );
      const approved = await review();
      const again = await review();

      expect(queue.body).toMatchObject({ total: 1, items: [{ id: purchaseId }] });
      expect(withoutStore.status).toBe(422);
      expect(approved.status).toBe(200);
      expect(approved.body).toMatchObject({
        status: 'APPROVED',
        statusReason: 'Store joined the mall',
        amountCents: 4_200,
        review: { reviewerId: ADMIN, reason: 'Store joined the mall' },
      });
      expect(again.status).toBe(409);
      await expect(outboxTypes()).resolves.toEqual([
        'ValidatePurchase',
        'StoreRegistered',
        'PurchaseApproved',
      ]);
    });

    it('FR-PU09: a decision needs a reason and a known decision', async () => {
      const { body } = await submit(ANA, keyNumber(1));
      await putInReview(String(body.id), 'ISSUER_MISMATCH', null);
      const send = (payload: object) =>
        asAdmin(
          http()
            .post(`/purchases/admin/purchases/${String(body.id)}/review`)
            .send(payload),
        );

      const responses = await Promise.all([
        send({ decision: 'REJECT', reason: '   ' }),
        send({ decision: 'MAYBE', reason: 'x' }),
        send({ decision: 'REJECT' }),
      ]);

      expect(responses.map((response) => response.status)).toEqual([422, 400, 400]);
    });
  });

  describe('without the broker', () => {
    it('FR-PU15: the DLQ cannot be read and says so with 503', async () => {
      const response = await asAdmin(http().get('/purchases/admin/validation-dlq'));

      expect(response.status).toBe(503);
    });

    it('NFR-G18: readiness reports the broker without depending on it', async () => {
      const response = await http().get('/health/ready');

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        status: 'degraded',
        checks: { database: 'up', broker: 'down' },
      });
    });
  });
});
