import {
  FAKE_SEFAZ_START_TIMEOUT_MS,
  FixedClock,
  startFakeSefaz,
  type StartedFakeSefaz,
} from '@mall/testing';
import { InvoiceKey } from '../src/domain/invoice-key';
import {
  DEFAULT_SEFAZ_SETTINGS,
  HttpFakeSefazValidator,
  type HttpFakeSefazSettings,
} from '../src/infra/sefaz/http-fake-sefaz.validator';
import { invoiceValidatorContract } from './contracts/invoice-validator.contract';
import { buildKey } from './invoice-keys';

let sefaz: StartedFakeSefaz;
let clock: FixedClock;

beforeAll(async () => {
  sefaz = await startFakeSefaz();
}, FAKE_SEFAZ_START_TIMEOUT_MS);

afterAll(async () => {
  await sefaz.container.stop();
});

beforeEach(async () => {
  clock = new FixedClock(new Date('2026-12-10T12:00:00.000Z'));
  const reset = await fetch(`${sefaz.url}/_admin/reset`, { method: 'POST' });
  if (reset.status !== 204) {
    throw new Error(`fake-sefaz reset answered ${String(reset.status)}`);
  }
});

function validator(overrides: Partial<HttpFakeSefazSettings> = {}): HttpFakeSefazValidator {
  return new HttpFakeSefazValidator(
    { ...DEFAULT_SEFAZ_SETTINGS, backoffBaseMs: 20, baseUrl: sefaz.url, ...overrides },
    clock,
  );
}

async function lookupsReceived(): Promise<number> {
  const response = await fetch(`${sefaz.url}/_admin/stats`);
  return ((await response.json()) as { nfceRequests: number }).nfceRequests;
}

async function seedKey(scenario: string): Promise<InvoiceKey> {
  const response = await fetch(`${sefaz.url}/_admin/invoices`);
  const invoices = (await response.json()) as { accessKey: string; scenario: string }[];
  const invoice = invoices.find((item) => item.scenario === scenario);
  return InvoiceKey.parse(invoice?.accessKey ?? '');
}

describe('HttpFakeSefazValidator against the real fake-sefaz', () => {
  describe('contract', () => {
    invoiceValidatorContract(() =>
      Promise.resolve({
        validator: validator(),
        register: async (key, invoice) => {
          const response = await fetch(`${sefaz.url}/_admin/invoices`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              accessKey: key.value,
              issuedAt: invoice.issuedAt.toISOString(),
              totalAmount: invoice.totalAmount,
              cpf: invoice.cpf,
            }),
          });
          expect(response.status).toBe(201);
        },
      }),
    );
  });

  it('NFR-PU01: reads a seeded invoice with one request', async () => {
    const key = await seedKey('approved-with-customer-cpf');

    const lookup = await validator().lookup(key);

    expect(lookup).toMatchObject({
      status: 'found',
      invoice: { buyerCpf: '52998224725', total: { cents: 8_950 } },
    });
    await expect(lookupsReceived()).resolves.toBe(1);
  });

  it('NFR-PU01: a 404 is an answer, not a failure: one request and no retry', async () => {
    const key = InvoiceKey.parse(buildKey({ number: '000000999' }));

    const lookup = await validator().lookup(key);

    expect(lookup).toEqual({ status: 'not-found' });
    await expect(lookupsReceived()).resolves.toBe(1);
  });

  it('NFR-PU02: a 5xx is retried, and after exactly 3 requests the lookup is unavailable', async () => {
    const key = await seedKey('approved');

    const lookup = await validator({ headers: { 'x-fake-scenario': 'error' } }).lookup(key);

    expect(lookup).toEqual({ status: 'unavailable' });
    await expect(lookupsReceived()).resolves.toBe(3);
  });

  it('NFR-PU02: a request past the timeout is abandoned and retried, 3 requests in all', async () => {
    const key = await seedKey('approved');
    const started = performance.now();

    const lookup = await validator({
      timeoutMs: 300,
      headers: { 'x-fake-scenario': 'timeout' },
    }).lookup(key);

    expect(lookup).toEqual({ status: 'unavailable' });
    expect(performance.now() - started).toBeLessThan(5_000);
    await expect(lookupsReceived()).resolves.toBe(3);
  });

  it('NFR-PU02: a slow answer within the 3 s timeout is used', async () => {
    const key = await seedKey('approved');

    const lookup = await validator({ headers: { 'x-fake-scenario': 'slow' } }).lookup(key);

    expect(lookup.status).toBe('found');
    await expect(lookupsReceived()).resolves.toBe(1);
  });

  it('NFR-PU02: with the circuit open, no request reaches SEFAZ until the open time has passed', async () => {
    const key = await seedKey('approved');
    const failing = validator({
      headers: { 'x-fake-scenario': 'error' },
      circuitBreaker: { failureThreshold: 1, openDurationMs: 30_000 },
    });

    await failing.lookup(key);
    const afterOpening = await lookupsReceived();
    const whileOpen = await failing.lookup(key);
    const duringOpen = await lookupsReceived();
    clock.advanceBy(30_000);
    await failing.lookup(key);
    const afterProbe = await lookupsReceived();

    expect(afterOpening).toBe(3);
    expect(whileOpen).toEqual({ status: 'unavailable' });
    expect(duringOpen).toBe(3);
    expect(afterProbe).toBe(6);
  });

  it('NFR-PU02: answers below the failure threshold keep the circuit closed', async () => {
    const key = await seedKey('approved');
    const sefazValidator = validator({
      circuitBreaker: { failureThreshold: 2, openDurationMs: 30_000 },
    });

    await expect(sefazValidator.lookup(key)).resolves.toMatchObject({ status: 'found' });
    await expect(sefazValidator.lookup(key)).resolves.toMatchObject({ status: 'found' });
    await expect(lookupsReceived()).resolves.toBe(2);
  });

  it('NFR-PU02: an unreachable SEFAZ is unavailable after the retries, without throwing', async () => {
    const key = await seedKey('approved');

    const lookup = await validator({ baseUrl: 'http://127.0.0.1:9', timeoutMs: 300 }).lookup(key);

    expect(lookup).toEqual({ status: 'unavailable' });
  });
});

describe('access keys from the fake-sefaz generator', () => {
  it.each([
    ['normal', [], false],
    ['contingency', ['--contingency'], true],
  ])(
    'FR-FS04 FR-PU03: every %s key printed by the generator in the image is accepted by InvoiceKey',
    async (_, flags, contingency) => {
      const result = await sefaz.container.exec([
        'node',
        'apps/fake-sefaz/dist/generate-invoice-key.js',
        '--count',
        '500',
        '--month',
        '2612',
        ...flags,
      ]);
      const keys = result.output.trim().split('\n');

      expect(result.exitCode).toBe(0);
      expect(keys).toHaveLength(500);
      expect(keys.map((key) => InvoiceKey.parse(key).isOfflineContingency)).toEqual(
        keys.map(() => contingency),
      );
    },
  );
});
