import { eventually, outsideRateLimit } from '@mall/testing';
import { randomInt, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { generateCpf } from '../../identity/test/support';

const root = path.resolve(__dirname, '../../..');
const env = parseEnv(readFileSync(path.join(root, '.env'), 'utf8'));
const gateway = `https://127.0.0.1:${String(env['EDGE_HTTPS_PUBLISHED_PORT'])}`;

interface Call {
  method?: string;
  token?: string;
  body?: object;
  headers?: Record<string, string>;
}

async function send(route: string, init: Call = {}): Promise<Response> {
  return outsideRateLimit(() =>
    fetch(`${gateway}${route}`, {
      method: init.method ?? 'GET',
      headers: {
        'content-type': 'application/json',
        ...(init.token === undefined ? {} : { authorization: `Bearer ${init.token}` }),
        ...init.headers,
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    }),
  );
}

async function call(route: string, init: Call = {}) {
  const response = await send(route, init);
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

async function login(email: string, password: string): Promise<{ id: string; token: string }> {
  const response = await call('/api/auth/login', { method: 'POST', body: { email, password } });
  expect(response.status).toBe(200);
  const token = String(response.body['accessToken']);
  const claims = JSON.parse(
    Buffer.from(String(token.split('.')[1]), 'base64url').toString('utf8'),
  ) as { sub: string };
  return { id: claims.sub, token };
}

describe('rewards on the compose stack, through the gateway', () => {
  it('FR-RW01 FR-RW05 FR-RW06 FR-RW09 FR-RW11: points become a voucher that is used once at the counter', async () => {
    const admin = await login(
      String(env['IDENTITY_ADMIN_EMAIL']),
      String(env['IDENTITY_ADMIN_PASSWORD']),
    );
    const email = `rewards-e2e-${randomUUID()}@example.com`;
    const password = 'rewards-e2e-1';
    await call('/api/auth/register', {
      method: 'POST',
      body: { name: 'Rewards E2E', email, cpf: generateCpf(randomInt(1, 899_999_999)), password },
    });
    const customer = await login(email, password);

    const reward = await call('/api/rewards/admin/rewards', {
      method: 'POST',
      token: admin.token,
      body: {
        type: 'PARKING',
        title: `E2E parking ${randomUUID()}`,
        hours: 2,
        pointsCost: 150,
        stock: 1,
        displayFrom: new Date(Date.now() - 60_000).toISOString(),
        fundedBy: 'MALL',
      },
    });
    expect(reward.status).toBe(201);
    await eventually(
      async () => {
        const credited = await call(`/api/wallet/admin/wallets/${customer.id}/adjustments`, {
          method: 'POST',
          token: admin.token,
          headers: { 'idempotency-key': randomUUID() },
          body: { points: 200, reason: 'E2E opening balance' },
        });
        expect(credited.status).toBe(201);
      },
      { timeoutMs: 30_000, intervalMs: 1_000 },
    );

    const redeemed = await call('/api/rewards/redemptions', {
      method: 'POST',
      token: customer.token,
      headers: { 'idempotency-key': randomUUID() },
      body: { rewardId: reward.body['id'] },
    });
    expect(redeemed.status).toBe(202);
    const issued = await eventually(
      async () => {
        const redemption = await call(`/api/rewards/redemptions/${String(redeemed.body['id'])}`, {
          token: customer.token,
        });
        expect(redemption.body['status']).toBe('ISSUED');
        return redemption.body;
      },
      { timeoutMs: 30_000, intervalMs: 500 },
    );
    const voucherId = String(issued['voucherId']);

    const vouchers = await call('/api/rewards/vouchers', { token: customer.token });
    const qr = await send(`/api/rewards/vouchers/${voucherId}/qr`, { token: customer.token });
    const balance = await call('/api/wallet/me', { token: customer.token });
    expect(vouchers.body['items']).toEqual([
      expect.objectContaining({ id: voucherId, status: 'ISSUED', type: 'PARKING', hours: 2 }),
    ]);
    expect(qr.status).toBe(200);
    expect(qr.headers.get('content-type')).toMatch(/^image\/svg\+xml/);
    expect(await qr.text()).toMatch(/^<svg /);
    expect(balance.body['balance']).toBe(50);

    const code = String((vouchers.body['items'] as { code: string }[])[0]?.code);
    const used = await call('/api/rewards/admin/vouchers/validate', {
      method: 'POST',
      token: admin.token,
      body: { code },
    });
    const again = await call('/api/rewards/admin/vouchers/validate', {
      method: 'POST',
      token: admin.token,
      body: { code },
    });
    const soldOut = await call('/api/rewards/redemptions', {
      method: 'POST',
      token: customer.token,
      headers: { 'idempotency-key': randomUUID() },
      body: { rewardId: reward.body['id'] },
    });

    expect(used).toMatchObject({ status: 200, body: { id: voucherId, status: 'USED' } });
    expect(again.status).toBe(409);
    expect(soldOut.status).toBe(409);
  });
});
