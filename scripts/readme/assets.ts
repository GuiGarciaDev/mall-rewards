import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { renderArchitecture } from './architecture-svg';
import { type LoadResult, renderLoadChart } from './load-chart';
import { screenshot, type ScreenshotRequest } from './screenshot';
import { parseCast, renderSvg } from './terminal-svg';
import { type JaegerTrace, renderTrace, segments, toRows } from './trace-svg';

// Spans of the framework's plumbing, left out so the hops between services stand out.
const HIDDEN_SPANS = /^(middleware|request handler|eval$|pg-pool.connect)/;

const root = path.resolve(__dirname, '../..');
const assets = path.join(root, 'docs/assets');
const only = new Set(process.argv.slice(2));
const wanted = (name: string): boolean => only.size === 0 || only.has(name);

function env(name: string, fallback: string): string {
  const file = path.join(root, '.env');
  const line = existsSync(file)
    ? readFileSync(file, 'utf8')
        .split(/\r?\n/)
        .find((entry) => entry.startsWith(`${name}=`))
    : undefined;
  return line ? line.slice(name.length + 1) : fallback;
}

function p95(report: string, name: string): number {
  const summary = JSON.parse(
    readFileSync(path.join(root, 'reports/load', `${report}.json`), 'utf8'),
  ) as {
    metrics: Record<string, { values?: Record<string, number> } & Record<string, unknown>>;
  };
  const metric = summary.metrics[`http_req_duration{name:${name}}`];
  const value = (metric?.values ?? metric)?.['p(95)'];
  if (typeof value !== 'number')
    throw new Error(`No p95 for ${name} in reports/load/${report}.json`);
  return value;
}

function loadChart(): void {
  const results: LoadResult[] = [
    {
      name: 'Login',
      requirement: 'NFR-ID05',
      load: '20 req/s',
      p95: p95('login', 'login'),
      target: 300,
    },
    {
      name: 'Balance',
      requirement: 'NFR-WA04',
      load: '100 req/s',
      p95: p95('balance', 'balance'),
      target: 50,
    },
    {
      name: 'Invoice submission',
      requirement: 'NFR-PU04',
      load: '20 req/s, SEFAZ at 5 s',
      p95: p95('submission', 'submission'),
      target: 150,
    },
    {
      name: 'Gateway overhead',
      requirement: 'NFR-GW05',
      load: '40 req/s',
      p95: p95('gateway-overhead', 'gateway') - p95('gateway-overhead', 'direct'),
      target: 20,
    },
  ];
  writeFileSync(
    path.join(assets, 'load-p95.svg'),
    renderLoadChart(
      results,
      'k6, 60 s per scenario, against the compose stack on one development laptop',
    ),
  );
}

function terminals(): void {
  const casts = path.join(assets, 'casts');
  for (const file of readdirSync(casts).filter((name) => name.endsWith('.cast'))) {
    const svg = renderSvg(parseCast(readFileSync(path.join(casts, file), 'utf8')));
    writeFileSync(path.join(assets, `terminal-${path.basename(file, '.cast')}.svg`), svg);
  }
}

async function grafanaJson<T>(base: string, auth: string, route: string): Promise<T> {
  const response = await fetch(`${base}${route}`, { headers: { authorization: auth } });
  if (!response.ok) throw new Error(`${route}: ${response.status}`);
  return (await response.json()) as T;
}

async function screenshots(): Promise<void> {
  await import('../../infra/trust-edge-ca.js');
  const grafana = `https://127.0.0.1:${env('EDGE_GRAFANA_PUBLISHED_PORT', '3443')}`;
  const edge = `https://127.0.0.1:${env('EDGE_HTTPS_PUBLISHED_PORT', '8443')}`;
  const auth = `Basic ${Buffer.from(`admin:${env('GRAFANA_ADMIN_PASSWORD', 'admin')}`).toString('base64')}`;
  const headers = { authorization: auth };
  // A registration: the request, the outbox in Identity, and the consumers of UserRegistered.
  const { data } = await grafanaJson<{ data: JaegerTrace[] }>(
    grafana,
    auth,
    `/api/datasources/proxy/uid/jaeger/api/traces?service=gateway&operation=${encodeURIComponent('POST /api/*path')}&limit=500&lookback=6h`,
  );
  const services = (trace: (typeof data)[number]): number =>
    new Set(trace.spans.map((span) => trace.processes[span.processID]?.serviceName)).size;
  const trace = [...data].sort(
    (a, b) => services(b) - services(a) || a.spans.length - b.spans.length,
  )[0];

  const requests: ScreenshotRequest[] = [
    {
      url: `${grafana}/d/mall-services?orgId=1&from=now-30m&to=now&theme=dark&kiosk`,
      output: path.join(assets, 'grafana-services.png'),
      width: 1440,
      height: 900,
      headers,
      settle: 6000,
    },
    {
      url: `${grafana}/d/mall-business?orgId=1&from=now-30m&to=now&theme=dark&kiosk`,
      output: path.join(assets, 'grafana-business.png'),
      width: 1440,
      height: 900,
      headers,
      settle: 6000,
    },
    {
      url: `${edge}/docs`,
      output: path.join(assets, 'api-docs.png'),
      width: 1280,
      height: 860,
      settle: 3000,
    },
  ];
  if (trace) {
    const rows = toRows(trace, HIDDEN_SPANS);
    writeFileSync(
      path.join(assets, 'trace.svg'),
      renderTrace(
        rows,
        segments(rows, 50),
        'A registration: the gateway, Identity and its outbox, then UserRegistered consumed by Wallet and Purchases',
      ),
    );
  }
  await screenshot(requests);
}

async function main(): Promise<void> {
  mkdirSync(assets, { recursive: true });
  if (wanted('architecture'))
    writeFileSync(path.join(assets, 'architecture.svg'), renderArchitecture());
  if (wanted('terminals')) terminals();
  if (wanted('load')) loadChart();
  if (wanted('screenshots')) await screenshots();
}

main().catch((error: unknown) => {
  process.stderr.write(`${String(error)}\n`);
  process.exit(1);
});
