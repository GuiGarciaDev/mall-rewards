import { spawnSync } from 'node:child_process';
import path from 'node:path';

const root = path.resolve(__dirname, '..');
const APPLICATION_SERVICES = ['identity', 'gateway'] as const;

function docker(...args: string[]): string {
  const result = spawnSync('docker', args, { cwd: root, encoding: 'utf8', timeout: 60_000 });
  if (result.status !== 0) {
    throw new Error(`docker ${args.join(' ')} failed:\n${result.stderr}`);
  }
  return result.stdout.trim();
}

function containerOf(service: string): string {
  return docker('compose', 'ps', '--quiet', service);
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

      expect(modules.split('\n')).toEqual(expect.arrayContaining(['@nestjs', '@mall']));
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

  it('NFR-GW03: the gateway is the only application service with a published port', () => {
    expect(hostBindings('gateway')).toEqual([
      { HostIp: '127.0.0.1', HostPort: expect.stringMatching(/^\d+$/) },
    ]);
    expect(hostBindings('identity')).toEqual([]);
  });
});
