import { eventually, outsideRateLimit } from '@mall/testing';
import { spawnSync } from 'node:child_process';
import { randomInt, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { generateCpf } from '../../identity/test/support';
import { buildKey } from './invoice-keys';

const root = path.resolve(__dirname, '../../..');
const env = parseEnv(readFileSync(path.join(root, '.env'), 'utf8'));
const gateway = `https://127.0.0.1:${String(env['EDGE_HTTPS_PUBLISHED_PORT'])}`;

/** fake-sefaz is reachable only from the backend network, so its admin API is called from inside. */
function registerInvoiceInFakeSefaz(invoice: object): void {
  const script = `fetch('http://127.0.0.1:3100/_admin/invoices', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: process.argv[1],
  }).then((response) => process.exit(response.status === 201 ? 0 : 1), () => process.exit(1));`;
  const result = spawnSync(
    'docker',
    ['compose', 'exec', '-T', 'fake-sefaz', 'node', '-e', script, JSON.stringify(invoice)],
    { cwd: root, encoding: 'utf8' },
  );
  if (result.status !== 0) {
    throw new Error(`could not register the invoice in fake-sefaz: ${result.stderr}`);
  }
}

async function call(route: string, init: { method?: string; token?: string; body?: object } = {}) {
  const response = await outsideRateLimit(() =>
    fetch(`${gateway}${route}`, {
      method: init.method ?? 'GET',
      headers: {
        'content-type': 'application/json',
        ...(init.token === undefined ? {} : { authorization: `Bearer ${init.token}` }),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    }),
  );
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

describe('purchases on the compose stack, through the gateway', () => {
  it('FR-PU03 FR-PU04 FR-PU05: register, login, submit an invoice and see it approved', async () => {
    const email = `purchases-e2e-${randomUUID()}@example.com`;
    const password = 'purchases-e2e-1';
    // An invoice of the store the purchases seed registers, unique to this run.
    const now = new Date();
    const accessKey = buildKey({
      yymm: now.toISOString().slice(2, 7).replace('-', ''),
      number: String(randomInt(1, 999_999_999)).padStart(9, '0'),
    });
    registerInvoiceInFakeSefaz({
      accessKey,
      issuedAt: new Date(now.getTime() - 60 * 60 * 1000).toISOString(),
      totalAmount: '199.90',
      cpf: null,
    });

    await call('/api/auth/register', {
      method: 'POST',
      body: { name: 'Purchases E2E', email, cpf: generateCpf(randomInt(1, 899_999_999)), password },
    });
    const login = await call('/api/auth/login', { method: 'POST', body: { email, password } });
    const token = String(login.body['accessToken']);
    const submitted = await call('/api/purchases', {
      method: 'POST',
      token,
      body: { invoice: accessKey },
    });

    expect(submitted.status).toBe(202);
    expect(submitted.body).toMatchObject({ invoiceKey: accessKey, status: 'PENDING' });
    const approved = await eventually(
      async () => {
        const detail = await call(`/api/purchases/${String(submitted.body['id'])}`, { token });
        expect(detail.body['status']).toBe('APPROVED');
        return detail;
      },
      { timeoutMs: 30_000, intervalMs: 1_000 },
    );
    expect(approved.body).toMatchObject({ amountCents: 19_990, statusReason: null });
  });
});
