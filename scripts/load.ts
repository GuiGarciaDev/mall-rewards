import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '..');
const K6_IMAGE = 'grafana/k6:2.4.0';
const SCRIPTS = ['login', 'balance', 'submission', 'gateway-overhead'] as const;
const SLOW_SEFAZ_MS = '5000';
const results = path.join(root, 'reports/load');

function run(command: string, args: string[], env: NodeJS.ProcessEnv = process.env): number {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', env });
  return result.status ?? 1;
}

function restartFakeSefaz(latencyMs: string): void {
  const status = run('docker', ['compose', 'up', '--detach', '--wait', 'fake-sefaz'], {
    ...process.env,
    FAKE_SEFAZ_LATENCY_MS: latencyMs,
  });
  if (status !== 0) {
    throw new Error('could not restart fake-sefaz');
  }
}

function k6(script: string): number {
  return run('docker', [
    'run',
    '--rm',
    '--network',
    'mall-rewards_backend',
    '--volume',
    `${path.join(root, 'load')}:/load:ro`,
    '--volume',
    `${results}:/results`,
    K6_IMAGE,
    'run',
    '--quiet',
    `/load/${script}.js`,
  ]);
}

/** The overhead the gateway measured itself over the last run, from its histogram. */
function gatewayOverheadP95(): string {
  const query =
    'histogram_quantile(0.95, sum by (le) (rate(gateway_proxy_overhead_seconds_bucket[90s])))';
  const answer = spawnSync(
    'docker',
    [
      'compose',
      'exec',
      '-T',
      'prometheus',
      'wget',
      '-q',
      '-O',
      '-',
      `http://127.0.0.1:9090/api/v1/query?query=${encodeURIComponent(query)}`,
    ],
    { cwd: root, encoding: 'utf8' },
  );
  const seconds = (JSON.parse(answer.stdout) as { data: { result: { value: [number, string] }[] } })
    .data.result[0]?.value[1];
  return seconds === undefined ? 'no samples' : `${(Number(seconds) * 1000).toFixed(1)} ms`;
}

const requested = process.argv.slice(2);
const selected = requested.length === 0 ? [...SCRIPTS] : requested;
const unknown = selected.filter((script) => !(SCRIPTS as readonly string[]).includes(script));
if (unknown.length > 0) {
  throw new Error(`unknown load scripts: ${unknown.join(', ')}; known: ${SCRIPTS.join(', ')}`);
}

mkdirSync(results, { recursive: true });
let failed = 0;
for (const script of selected) {
  if (script === 'submission') {
    restartFakeSefaz(SLOW_SEFAZ_MS);
  }
  try {
    failed += k6(script) === 0 ? 0 : 1;
  } finally {
    if (script === 'submission') {
      restartFakeSefaz(process.env['FAKE_SEFAZ_LATENCY_MS'] ?? '0');
    }
  }
  if (script === 'gateway-overhead') {
    process.stdout.write(
      `gateway-overhead: measured by the gateway, p95 ${gatewayOverheadP95()}\n`,
    );
  }
}
process.exit(failed === 0 ? 0 : 1);
