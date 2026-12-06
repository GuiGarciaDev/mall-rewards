import { eventually, outsideRateLimit } from '@mall/testing';
import { spawnSync } from 'node:child_process';
import { randomInt, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { generateCpf } from '../apps/identity/test/support';
import { buildKey } from '../apps/purchases/test/invoice-keys';

const root = path.resolve(__dirname, '..');
const env = parseEnv(readFileSync(path.join(root, '.env'), 'utf8'));
const edge = `https://127.0.0.1:${String(env['EDGE_HTTPS_PUBLISHED_PORT'])}`;
const grafana = `https://127.0.0.1:${String(env['EDGE_GRAFANA_PUBLISHED_PORT'])}`;
const grafanaLogin = `Basic ${Buffer.from(`admin:${String(env['GRAFANA_ADMIN_PASSWORD'])}`).toString('base64')}`;

function docker(...args: string[]): string {
  const result = spawnSync('docker', args, { cwd: root, encoding: 'utf8', timeout: 60_000 });
  if (result.status !== 0) {
    throw new Error(`docker ${args.join(' ')} failed:\n${result.stderr}`);
  }
  return result.stdout.trim();
}

/** Jaeger and Prometheus have no published port: they are read from inside the telemetry network. */
function readInside(url: string): unknown {
  return JSON.parse(docker('compose', 'exec', '-T', 'prometheus', 'wget', '-q', '-O', '-', url));
}

function registerInvoiceInFakeSefaz(invoice: object): void {
  const script = `fetch('http://127.0.0.1:3100/_admin/invoices', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: process.argv[1],
  }).then((response) => process.exit(response.status === 201 ? 0 : 1), () => process.exit(1));`;
  docker('compose', 'exec', '-T', 'fake-sefaz', 'node', '-e', script, JSON.stringify(invoice));
}

async function call(route: string, init: { method?: string; token?: string; body?: object } = {}) {
  const response = await outsideRateLimit(() =>
    fetch(`${edge}${route}`, {
      method: init.method ?? 'GET',
      headers: {
        'content-type': 'application/json',
        ...(init.token === undefined ? {} : { authorization: `Bearer ${init.token}` }),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    }),
  );
  return {
    status: response.status,
    correlationId: response.headers.get('x-correlation-id'),
    body: (await response.json()) as Record<string, unknown>,
  };
}

async function customerWithApprovedPurchase() {
  const email = `observability-e2e-${randomUUID()}@example.com`;
  const password = 'observability-e2e-1';
  const now = new Date();
  const accessKey = buildKey({
    yymm: now.toISOString().slice(2, 7).replace('-', ''),
    number: String(randomInt(1, 999_999_999)).padStart(9, '0'),
  });
  registerInvoiceInFakeSefaz({
    accessKey,
    issuedAt: new Date(now.getTime() - 60 * 60 * 1000).toISOString(),
    totalAmount: '50.00',
    cpf: null,
  });
  await call('/api/auth/register', {
    method: 'POST',
    body: {
      name: 'Observability E2E',
      email,
      cpf: generateCpf(randomInt(1, 899_999_999)),
      password,
    },
  });
  const login = await call('/api/auth/login', { method: 'POST', body: { email, password } });
  const token = String(login.body['accessToken']);
  const submitted = await call('/api/purchases', {
    method: 'POST',
    token,
    body: { invoice: accessKey },
  });
  await eventually(
    async () => {
      expect((await call('/api/wallet/me', { token })).body['balance']).toBe(50);
    },
    { timeoutMs: 30_000, intervalMs: 1_000 },
  );
  return { token, submitted };
}

interface OtlpTraces {
  result: {
    resourceSpans: {
      resource: { attributes: { key: string; value: { stringValue?: string } }[] };
      scopeSpans: { spans: { traceId: string; name: string }[] }[];
    }[];
  };
}

/** Every span of the traces holding a span with this correlation id, from Jaeger's v3 API. */
function spansOfCorrelationId(correlationId: string) {
  const now = Date.now();
  const query = new URLSearchParams({
    'query.service_name': 'gateway',
    'query.attributes': JSON.stringify({ 'mall.correlation_id': correlationId }),
    'query.start_time_min': new Date(now - 60 * 60 * 1000).toISOString(),
    'query.start_time_max': new Date(now + 60 * 1000).toISOString(),
    'query.search_depth': '20',
  });
  const traces = readInside(`http://jaeger:16686/api/v3/traces?${query.toString()}`) as OtlpTraces;
  return traces.result.resourceSpans.flatMap(({ resource, scopeSpans }) => {
    const service = resource.attributes.find(({ key }) => key === 'service.name')?.value
      .stringValue;
    return scopeSpans.flatMap(({ spans }) =>
      spans.map(({ traceId, name }) => ({ traceId, service, name })),
    );
  });
}

interface PrometheusResult {
  metric: Record<string, string>;
  value: [number, string];
}

function prometheus(query: string): PrometheusResult[] {
  const answer = readInside(
    `http://127.0.0.1:9090/api/v1/query?query=${encodeURIComponent(query)}`,
  ) as { data: { result: PrometheusResult[] } };
  return answer.data.result;
}

describe('observability on the compose stack', () => {
  let customer: Awaited<ReturnType<typeof customerWithApprovedPurchase>>;

  beforeAll(async () => {
    customer = await customerWithApprovedPurchase();
  });

  it('NFR-G16: an invoice submission is one trace across the gateway, purchases and the wallet consumer', async () => {
    const correlationId = String(customer.submitted.correlationId);

    // The wallet's consumer span is the last to be exported: once it is there, the trace is whole.
    const spans = await eventually(
      () => {
        const found = spansOfCorrelationId(correlationId);
        expect(found).toContainEqual(
          expect.objectContaining({ service: 'wallet', name: 'wallet.purchases process' }),
        );
        return found;
      },
      { timeoutMs: 30_000, intervalMs: 1_000 },
    );

    expect(new Set(spans.map((span) => span.traceId)).size).toBe(1);
    expect(spans.map(({ service, name }) => `${String(service)}: ${name}`)).toEqual(
      expect.arrayContaining([
        'gateway: POST /api/*path',
        'purchases: POST /purchases',
        expect.stringMatching(/^purchases: .+ publish$/),
        expect.stringMatching(/^purchases: purchases..+ process$/),
        expect.stringMatching(/^wallet: .+ process$/),
      ]),
    );
  });

  it('NFR-G17: Prometheus scrapes every service and the broker', async () => {
    await eventually(
      () => {
        const up = prometheus('up').map((series) => [
          `${String(series.metric['job'])} ${String(series.metric['instance'])}`,
          series.value[1],
        ]);
        expect(Object.fromEntries(up)).toEqual({
          'services identity:3001': '1',
          'services gateway:3000': '1',
          'services purchases:3002': '1',
          'services wallet:3003': '1',
          'services rewards:3004': '1',
          'rabbitmq rabbitmq:15692': '1',
          'rabbitmq-queues rabbitmq:15692': '1',
        });
      },
      { timeoutMs: 30_000, intervalMs: 1_000 },
    );
  });

  it('NFR-G17: the business metrics count the validation and the queues report their depth', async () => {
    await eventually(
      () => {
        expect(prometheus('purchases_validations_total{outcome="APPROVED"}')).not.toEqual([]);
        expect(
          prometheus('rabbitmq_detailed_queue_messages').map((series) => series.metric['queue']),
        ).toEqual(expect.arrayContaining([expect.stringMatching(/^wallet\./)]));
        expect(
          Number(prometheus('sum(gateway_proxy_overhead_seconds_count)')[0]?.value[1]),
        ).toBeGreaterThan(0);
      },
      { timeoutMs: 30_000, intervalMs: 1_000 },
    );
  });

  it('NFR-G17: the edge proxy does not expose the metrics', async () => {
    const response = await fetch(`${edge}/metrics`);

    expect(response.status).toBe(404);
  });

  it('NFR-G17: Grafana, behind the edge proxy, asks for a login and has the dashboards provisioned', async () => {
    const anonymous = await fetch(`${grafana}/api/search`);
    const search = await fetch(`${grafana}/api/search?type=dash-db`, {
      headers: { authorization: grafanaLogin },
    });
    const datasources = await fetch(`${grafana}/api/datasources`, {
      headers: { authorization: grafanaLogin },
    });

    expect(anonymous.status).toBe(401);
    expect(
      ((await search.json()) as { uid: string }[]).map((dashboard) => dashboard.uid).sort(),
    ).toEqual(['mall-business', 'mall-services']);
    expect(
      ((await datasources.json()) as { uid: string }[]).map((source) => source.uid).sort(),
    ).toEqual(['jaeger', 'prometheus']);
  });

  it.each(['jaeger', 'prometheus'])(
    'NFR-G16 NFR-G17: Grafana reaches its %s data source',
    async (uid) => {
      const health = await fetch(`${grafana}/api/datasources/uid/${uid}/health`, {
        headers: { authorization: grafanaLogin },
      });

      expect(await health.json()).toMatchObject({ status: 'OK' });
    },
  );

  it('FR-GW07: the aggregated documentation, through the edge, has every service', async () => {
    const document = (await (await fetch(`${edge}/docs/json`)).json()) as {
      paths: Record<string, unknown>;
      'x-unavailable-services'?: string[];
    };

    expect(document['x-unavailable-services']).toBeUndefined();
    expect(Object.keys(document.paths)).toEqual(
      expect.arrayContaining([
        '/api/me/home',
        '/api/auth/login',
        '/api/purchases',
        '/api/wallet/me',
        '/api/rewards/catalog',
      ]),
    );
  });

  it('FR-GW05 FR-GW06 NFR-G19: with the wallet stopped the home still answers, its balance flagged unavailable', async () => {
    const stopping = Date.now();
    docker('compose', 'stop', 'wallet');
    const stoppedAfterMs = Date.now() - stopping;
    try {
      // Compose kills what is still running after 10 s, with exit code 137.
      expect(
        docker(
          'inspect',
          '--format',
          '{{.State.ExitCode}}',
          docker('compose', 'ps', '--all', '--quiet', 'wallet'),
        ),
      ).toBe('0');
      expect(stoppedAfterMs).toBeLessThan(10_000);

      const home = await call('/api/me/home', { token: customer.token });

      expect(home.status).toBe(200);
      expect(home.body).toEqual({
        balance: { available: false },
        recentPurchases: {
          available: true,
          data: [expect.objectContaining({ id: customer.submitted.body['id'] })],
        },
        featuredRewards: { available: true, data: expect.any(Array) as unknown },
      });
    } finally {
      docker('compose', 'up', '--detach', '--wait', 'wallet');
    }

    const recovered = await eventually(
      async () => {
        const home = await call('/api/me/home', { token: customer.token });
        expect(home.body['balance']).toEqual({
          available: true,
          data: expect.objectContaining({ balance: 50 }),
        });
        return home;
      },
      { timeoutMs: 60_000, intervalMs: 2_000 },
    );
    expect(recovered.status).toBe(200);
  });
});
