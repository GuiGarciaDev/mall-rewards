import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { buildAccessKey, isValidAccessKey, KeyEmission } from '../src/domain/access-key';
import type { BehaviorSettings } from '../src/domain/behavior';
import { InvoiceRegistry } from '../src/domain/invoice-registry';
import { buildSeedInvoices } from '../src/domain/seed';
import { createFakeSefazApp } from '../src/infra/create-app';
import seedFile from '../src/seed/invoices.json';

const NOW = new Date('2026-12-15T12:00:00.000Z');
const FAST: BehaviorSettings = { latencyMs: 0, failureRate: 0, slowMs: 300, timeoutMs: 300 };

const CONTINGENCY_KEY = buildAccessKey({
  stateCode: 35,
  year: 2026,
  month: 12,
  cnpj: '11222333000181',
  series: 1,
  number: 900,
  emission: KeyEmission.OFFLINE_CONTINGENCY,
  randomCode: 4_242,
});

interface Running {
  url: string;
  registry: InvoiceRegistry;
  close: () => Promise<void>;
}

async function start(
  behavior: Partial<BehaviorSettings> = {},
  random = () => 0.5,
): Promise<Running> {
  const registry = new InvoiceRegistry(() => buildSeedInvoices(seedFile, NOW));
  const app = createFakeSefazApp({ behavior: { ...FAST, ...behavior }, registry, random });
  const server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => {
      resolve(listening);
    });
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${String(port)}`,
    registry,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
  };
}

function seedKey(registry: InvoiceRegistry, scenario: string): string {
  const invoice = registry.list().find((item) => item.scenario === scenario);
  if (invoice === undefined) {
    throw new Error(`no seed invoice for ${scenario}`);
  }
  return invoice.accessKey;
}

function draws(values: number[]): () => number {
  const remaining = [...values];
  return () => remaining.shift() ?? 1;
}

async function timed<T>(action: () => Promise<T>): Promise<{ result: T; elapsedMs: number }> {
  const started = performance.now();
  const result = await action();
  return { result, elapsedMs: performance.now() - started };
}

describe('fake-sefaz over HTTP', () => {
  let running: Running;

  afterEach(async () => {
    await running.close();
  });

  describe('lookups', () => {
    beforeEach(async () => {
      running = await start();
    });

    it('FR-FS01: answers a known key with CNPJ, issue date, total amount and CPF', async () => {
      const key = seedKey(running.registry, 'approved-with-customer-cpf');

      const response = await fetch(`${running.url}/nfce/${key}`);

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        accessKey: key,
        cnpj: '11222333000181',
        issuedAt: '2026-12-13T12:00:00.000Z',
        totalAmount: '89.50',
        cpf: '52998224725',
      });
    });

    it('FR-FS01: answers null for an invoice without a CPF', async () => {
      const response = await fetch(`${running.url}/nfce/${seedKey(running.registry, 'approved')}`);

      await expect(response.json()).resolves.toMatchObject({ cpf: null, totalAmount: '159.90' });
    });

    it('FR-FS01: answers 404 for a well-formed key it does not know', async () => {
      const response = await fetch(`${running.url}/nfce/${CONTINGENCY_KEY}`);

      expect(response.status).toBe(404);
      expect(response.headers.get('content-type')).toMatch(/application\/problem\+json/);
      await expect(response.json()).resolves.toEqual({
        type: 'about:blank',
        title: 'Invoice not found',
        status: 404,
      });
    });

    it('FR-FS01: answers 400 for a key that is not 44 digits', async () => {
      const response = await fetch(`${running.url}/nfce/${CONTINGENCY_KEY.slice(0, 43)}`);

      expect(response.status).toBe(400);
    });

    it('FR-FS02: lists the seed with a valid key for every scenario', async () => {
      const response = await fetch(`${running.url}/_admin/invoices`);
      const invoices = (await response.json()) as { accessKey: string; scenario: string }[];

      expect(invoices).toHaveLength(6);
      expect(invoices.every((invoice) => isValidAccessKey(invoice.accessKey))).toBe(true);
      expect(invoices.map((invoice) => invoice.scenario)).toContain('unregistered-store');
    });

    it('FR-FS03: an invoice registered at runtime is found by the next lookup', async () => {
      const before = await fetch(`${running.url}/nfce/${CONTINGENCY_KEY}`);

      const registered = await fetch(`${running.url}/_admin/invoices`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          accessKey: CONTINGENCY_KEY,
          issuedAt: '2026-12-15T09:30:00-03:00',
          totalAmount: '12.5',
          scenario: 'contingency',
        }),
      });
      const after = await fetch(`${running.url}/nfce/${CONTINGENCY_KEY}`);

      expect(before.status).toBe(404);
      expect(registered.status).toBe(201);
      expect(after.status).toBe(200);
      await expect(after.json()).resolves.toEqual({
        accessKey: CONTINGENCY_KEY,
        cnpj: '11222333000181',
        issuedAt: '2026-12-15T12:30:00.000Z',
        totalAmount: '12.5',
        cpf: null,
      });
    });

    it('FR-FS03: refuses to register a key twice', async () => {
      const register = () =>
        fetch(`${running.url}/_admin/invoices`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            accessKey: CONTINGENCY_KEY,
            issuedAt: '2026-12-15T12:00:00Z',
            totalAmount: '1.00',
          }),
        });

      expect((await register()).status).toBe(201);
      expect((await register()).status).toBe(409);
    });

    it.each([
      [
        'a wrong check digit',
        {
          accessKey: `${CONTINGENCY_KEY.slice(0, 43)}${String((Number(CONTINGENCY_KEY[43]) + 1) % 10)}`,
        },
      ],
      ['a total with a comma', { totalAmount: '1,00' }],
      ['a date without offset', { issuedAt: '2026-12-15T12:00:00' }],
      ['a CPF with 10 digits', { cpf: '5299822472' }],
      ['an unknown field', { storeName: 'x' }],
    ])('FR-FS03: refuses an invoice with %s', async (_, override) => {
      const response = await fetch(`${running.url}/_admin/invoices`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          accessKey: CONTINGENCY_KEY,
          issuedAt: '2026-12-15T12:00:00Z',
          totalAmount: '1.00',
          ...override,
        }),
      });

      expect(response.status).toBe(400);
      expect((await fetch(`${running.url}/nfce/${CONTINGENCY_KEY}`)).status).toBe(404);
    });

    it('FR-FS03: refuses a body that is not JSON', async () => {
      const response = await fetch(`${running.url}/_admin/invoices`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{',
      });

      expect(response.status).toBe(400);
    });

    it('NFR-FS03: counts every lookup, and reset brings back the seed and a zero count', async () => {
      await fetch(`${running.url}/nfce/${CONTINGENCY_KEY}`);
      await fetch(`${running.url}/nfce/123`);
      await fetch(`${running.url}/nfce/${CONTINGENCY_KEY}`, {
        headers: { 'x-fake-scenario': 'error' },
      });
      await fetch(`${running.url}/_admin/invoices`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          accessKey: CONTINGENCY_KEY,
          issuedAt: '2026-12-15T12:00:00Z',
          totalAmount: '1.00',
        }),
      });
      const stats = await (await fetch(`${running.url}/_admin/stats`)).json();

      const reset = await fetch(`${running.url}/_admin/reset`, { method: 'POST' });
      const statsAfter = await (await fetch(`${running.url}/_admin/stats`)).json();
      const lookupAfter = await fetch(`${running.url}/nfce/${CONTINGENCY_KEY}`);

      expect(stats).toEqual({ nfceRequests: 3 });
      expect(reset.status).toBe(204);
      expect(statsAfter).toEqual({ nfceRequests: 0 });
      expect(lookupAfter.status).toBe(404);
    });

    it('NFR-G18: answers the health probes', async () => {
      const live = await fetch(`${running.url}/health/live`);
      const ready = await fetch(`${running.url}/health/ready`);

      expect([live.status, ready.status]).toEqual([200, 200]);
    });
  });

  describe('forced scenarios', () => {
    beforeEach(async () => {
      running = await start();
    });

    it('NFR-FS02: error answers 500 even for a known key', async () => {
      const response = await fetch(`${running.url}/nfce/${seedKey(running.registry, 'approved')}`, {
        headers: { 'x-fake-scenario': 'error' },
      });

      expect(response.status).toBe(500);
    });

    it('NFR-FS02: slow answers normally after the slow delay', async () => {
      const key = seedKey(running.registry, 'approved');

      const { result, elapsedMs } = await timed(() =>
        fetch(`${running.url}/nfce/${key}`, { headers: { 'x-fake-scenario': 'slow' } }),
      );

      expect(result.status).toBe(200);
      expect(elapsedMs).toBeGreaterThanOrEqual(290);
    });

    it('NFR-FS02: timeout closes the connection without an answer', async () => {
      const key = seedKey(running.registry, 'approved');

      const { result, elapsedMs } = await timed(() =>
        fetch(`${running.url}/nfce/${key}`, { headers: { 'x-fake-scenario': 'timeout' } }).then(
          () => 'answered',
          () => 'closed',
        ),
      );

      expect(result).toBe('closed');
      expect(elapsedMs).toBeGreaterThanOrEqual(290);
    });

    it('NFR-FS02: refuses an unknown scenario instead of ignoring it', async () => {
      const response = await fetch(`${running.url}/nfce/${seedKey(running.registry, 'approved')}`, {
        headers: { 'x-fake-scenario': 'crash' },
      });

      expect(response.status).toBe(400);
    });
  });

  describe('configured behavior', () => {
    it('NFR-FS01: delays every lookup by the configured latency', async () => {
      running = await start({ latencyMs: 300 });
      const key = seedKey(running.registry, 'approved');

      const { result, elapsedMs } = await timed(() => fetch(`${running.url}/nfce/${key}`));

      expect(result.status).toBe(200);
      expect(elapsedMs).toBeGreaterThanOrEqual(290);
    });

    it('NFR-FS01: fails the share of lookups set by the failure rate', async () => {
      running = await start({ failureRate: 0.3 }, draws([0.1, 0.7, 0.29, 0.3]));
      const key = seedKey(running.registry, 'approved');

      const statuses: number[] = [];
      for (let attempt = 0; attempt < 4; attempt += 1) {
        statuses.push((await fetch(`${running.url}/nfce/${key}`)).status);
      }

      expect(statuses).toEqual([500, 200, 500, 200]);
    });

    it('NFR-FS01: with failure rate 1 every lookup fails', async () => {
      running = await start({ failureRate: 1 }, Math.random);
      const key = seedKey(running.registry, 'approved');

      const statuses = await Promise.all(
        Array.from({ length: 10 }, async () => (await fetch(`${running.url}/nfce/${key}`)).status),
      );

      expect(statuses).toEqual(Array.from({ length: 10 }, () => 500));
    });
  });
});
