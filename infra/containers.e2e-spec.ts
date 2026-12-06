import { spawnSync } from 'node:child_process';
import path from 'node:path';

const root = path.resolve(__dirname, '..');
const APPLICATION_SERVICES = ['identity', 'gateway', 'fake-sefaz'] as const;
const RUNTIME_MODULES: Record<(typeof APPLICATION_SERVICES)[number], string[]> = {
  identity: ['@nestjs', '@mall'],
  gateway: ['@nestjs', '@mall'],
  'fake-sefaz': ['express', '@mall'],
};
const INFRASTRUCTURE_SERVICES = [
  'postgres',
  'mongo',
  'redis-identity',
  'redis-gateway',
  'redis-wallet',
  'redis-rewards',
  'rabbitmq',
] as const;
const JOBS = ['identity-migrate', 'identity-seed'] as const;
const BACKEND_ONLY = [...INFRASTRUCTURE_SERVICES, ...JOBS, 'identity', 'fake-sefaz'] as const;

function networksOf(service: string): string[] {
  const networks = JSON.parse(
    docker('inspect', '--format', '{{json .NetworkSettings.Networks}}', containerOf(service)),
  ) as Record<string, unknown>;
  return Object.keys(networks)
    .map((name) => name.replace(/^mall-rewards_/, ''))
    .sort();
}

/** Resolves a name from a throwaway container attached to `network`, as a peer there would. */
function resolvesFrom(network: string, host: string): boolean {
  const result = spawnSync(
    'docker',
    [
      'run',
      '--rm',
      '--network',
      `mall-rewards_${network}`,
      'node:26-alpine',
      'node',
      '-e',
      `require('node:dns').lookup(${JSON.stringify(host)}, (error) => process.exit(error ? 1 : 0))`,
    ],
    { cwd: root, encoding: 'utf8', timeout: 60_000 },
  );
  return result.status === 0;
}

function docker(...args: string[]): string {
  const result = spawnSync('docker', args, { cwd: root, encoding: 'utf8', timeout: 120_000 });
  if (result.status !== 0) {
    throw new Error(`docker ${args.join(' ')} failed:\n${result.stderr}`);
  }
  return result.stdout.trim();
}

function containerOf(service: string): string {
  return docker('compose', 'ps', '--all', '--quiet', service);
}

function state(service: string, field: string): string {
  return docker('inspect', '--format', `{{.State.${field}}}`, containerOf(service));
}

interface ComposeConfig {
  services: Record<string, { ports?: { host_ip?: string; published?: string }[] }>;
}

function composeConfig(...files: string[]): ComposeConfig {
  return JSON.parse(
    docker('compose', ...files.flatMap((file) => ['-f', file]), 'config', '--format', 'json'),
  ) as ComposeConfig;
}

interface PortBinding {
  HostIp: string;
  HostPort: string;
}

function hostBindings(service: string): PortBinding[] {
  const ports = JSON.parse(
    docker('inspect', '--format', '{{json .NetworkSettings.Ports}}', containerOf(service)),
  ) as Record<string, PortBinding[] | null>;
  return Object.values(ports).flatMap((bindings) => bindings ?? []);
}

describe('application containers started by npm run setup', () => {
  it.each(APPLICATION_SERVICES)('NFR-G24: %s runs as a non-root user', (service) => {
    expect(docker('compose', 'exec', '-T', service, 'id', '-u')).not.toBe('0');
    expect(docker('inspect', '--format', '{{.Config.User}}', containerOf(service))).toBe('node');
  });

  it.each(APPLICATION_SERVICES)(
    'NFR-G24: %s declares a healthcheck and reports healthy',
    (service) => {
      const container = containerOf(service);

      expect(docker('inspect', '--format', '{{json .Config.Healthcheck.Test}}', container)).toMatch(
        /health\/ready/,
      );
      expect(docker('inspect', '--format', '{{.State.Health.Status}}', container)).toBe('healthy');
    },
  );

  it.each(APPLICATION_SERVICES)(
    'NFR-G24: the multi-stage image of %s ships compiled code without dev dependencies or sources',
    (service) => {
      const listing = docker(
        'compose',
        'exec',
        '-T',
        service,
        'sh',
        '-c',
        `ls node_modules; echo ---; ls apps/${service}`,
      );
      const [modules = '', app = ''] = listing.split('---');

      expect(modules.split('\n')).toEqual(expect.arrayContaining(RUNTIME_MODULES[service]));
      expect(modules.split('\n')).not.toEqual(
        expect.arrayContaining([
          expect.stringMatching(
            /^(typescript|jest|@swc|prisma|eslint|testcontainers|@testcontainers)$/,
          ),
        ]),
      );
      expect(app.trim().split('\n').sort()).toEqual(['dist', 'package.json']);
    },
  );

  it('NFR-GW03: the edge proxy is the only container with published ports, all on 127.0.0.1', () => {
    expect(hostBindings('edge').map((binding) => binding.HostIp)).toEqual([
      '127.0.0.1',
      '127.0.0.1',
      '127.0.0.1',
    ]);
    expect(hostBindings('gateway')).toEqual([]);
    expect(hostBindings('grafana')).toEqual([]);
    expect(hostBindings('prometheus')).toEqual([]);
    expect(hostBindings('jaeger')).toEqual([]);
    expect(hostBindings('identity')).toEqual([]);
    expect(hostBindings('fake-sefaz')).toEqual([]);
  });

  it('NFR-FS04: only the development override publishes the fake-sefaz port, on 127.0.0.1', () => {
    const published = composeConfig('docker-compose.yml', 'docker-compose.dev.yml').services[
      'fake-sefaz'
    ]?.ports;

    expect(composeConfig('docker-compose.yml').services['fake-sefaz']?.ports).toBeUndefined();
    expect(published?.map((port) => [port.host_ip, port.published])).toEqual([
      ['127.0.0.1', '3100'],
    ]);
  });

  it('NFR-FS04: fake-sefaz is reachable from the backend network and not from the edge', () => {
    expect(resolvesFrom('backend', 'fake-sefaz')).toBe(true);
    expect(resolvesFrom('edge', 'fake-sefaz')).toBe(false);
  });

  it('NFR-GW03: the edge proxy runs as a non-root user', () => {
    expect(docker('compose', 'exec', '-T', 'edge', 'id', '-u')).not.toBe('0');
  });

  it.each(JOBS)('NFR-G30: the %s job ran to completion and exited 0', (job) => {
    expect(state(job, 'Status')).toBe('exited');
    expect(state(job, 'ExitCode')).toBe('0');
  });

  it('NFR-G30: identity starts only after the migration and seed jobs finish', () => {
    // A fresh identity container: compose runs both jobs again first, so the order observed
    // here does not depend on what was started by hand before.
    docker('compose', 'rm', '--stop', '--force', 'identity');
    docker('compose', 'up', '--detach', '--wait', 'identity');
    const started = Date.parse(state('identity', 'StartedAt'));

    expect(Date.parse(state('identity-migrate', 'FinishedAt'))).toBeLessThan(started);
    expect(Date.parse(state('identity-seed', 'FinishedAt'))).toBeLessThan(started);
    expect(Date.parse(state('identity-migrate', 'FinishedAt'))).toBeLessThan(
      Date.parse(state('identity-seed', 'StartedAt')),
    );
  });

  it.each(INFRASTRUCTURE_SERVICES)('NFR-G30: %s publishes no port on the host', (service) => {
    expect(hostBindings(service)).toEqual([]);
  });

  it.each(INFRASTRUCTURE_SERVICES)(
    'NFR-G30: only the development override publishes the ports of %s, on 127.0.0.1',
    (service) => {
      const hostIps = composeConfig('docker-compose.yml', 'docker-compose.dev.yml').services[
        service
      ]?.ports?.map((port) => port.host_ip);

      expect(composeConfig('docker-compose.yml').services[service]?.ports).toBeUndefined();
      expect(new Set(hostIps)).toEqual(new Set(['127.0.0.1']));
    },
  );

  it('NFR-G29: the gateway is the only service on both the edge and the backend networks', () => {
    expect(networksOf('gateway')).toEqual(['backend', 'edge']);
  });

  it('NFR-G29: the edge proxy is only on the edge network', () => {
    expect(networksOf('edge')).toEqual(['edge']);
  });

  it.each(BACKEND_ONLY)('NFR-G29: %s is only on the backend network', (service) => {
    expect(networksOf(service)).toEqual(['backend']);
  });

  it.each(['jaeger', 'prometheus'])(
    'NFR-G29: %s is on the backend network, to reach the services, and on the telemetry one',
    (service) => {
      expect(networksOf(service)).toEqual(['backend', 'telemetry']);
    },
  );

  it('NFR-G29: Grafana is on the edge network and the telemetry one, never on the backend', () => {
    expect(networksOf('grafana')).toEqual(['edge', 'telemetry']);
  });

  it('NFR-G29: from the edge network neither Prometheus nor Jaeger resolves', () => {
    expect(resolvesFrom('edge', 'prometheus')).toBe(false);
    expect(resolvesFrom('edge', 'jaeger')).toBe(false);
  });

  it('NFR-G29: from the edge network the gateway resolves, and identity and the databases do not', () => {
    expect(resolvesFrom('edge', 'gateway')).toBe(true);
    expect(resolvesFrom('edge', 'identity')).toBe(false);
    expect(resolvesFrom('edge', 'postgres')).toBe(false);
    expect(resolvesFrom('edge', 'redis-identity')).toBe(false);
  });
});
