import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';

const root = path.resolve(__dirname, '..');
const env = parseEnv(readFileSync(path.join(root, '.env'), 'utf8'));

function required(name: string): string {
  const value = env[name];
  if (value === undefined) {
    throw new Error(`${name} is missing from .env; run npm run setup`);
  }
  return value;
}

interface ExecResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

/**
 * Runs a command inside a service container. The infrastructure publishes no port outside the
 * development override (NFR-G30), so these checks connect from inside the stack.
 */
function exec(service: string, command: string[], environment: Record<string, string> = {}) {
  const variables = Object.entries(environment).flatMap(([name, value]) => [
    '-e',
    `${name}=${value}`,
  ]);
  const result = spawnSync('docker', ['compose', 'exec', '-T', ...variables, service, ...command], {
    cwd: root,
    encoding: 'utf8',
    timeout: 60_000,
  });
  return { status: result.status, stdout: result.stdout.trim(), stderr: result.stderr.trim() };
}

function psql(user: string, database: string): ExecResult {
  // Over TCP, so the password is checked; the local socket of the image trusts every user.
  return exec(
    'postgres',
    ['psql', '-h', '127.0.0.1', '-U', user, '-d', database, '-tAc', 'SELECT current_database()'],
    { PGPASSWORD: required(`${user.toUpperCase()}_DB_PASSWORD`) },
  );
}

describe('local infrastructure started by npm run setup', () => {
  it('NFR-G25: exposes one PostgreSQL database per service, isolated from each other', () => {
    const own = psql('purchases', 'purchases');
    const other = psql('purchases', 'wallet');

    expect(own).toMatchObject({ status: 0, stdout: 'purchases' });
    expect(other.status).not.toBe(0);
    expect(other.stderr).toMatch(/permission denied for database "wallet"/);
  });

  it('NFR-G25: runs MongoDB as a replica set with a writable primary for transactions', () => {
    const script = `
      const items = db.getSiblingDB('setup_check').items;
      items.deleteMany({});
      const session = db.getMongo().startSession();
      session.withTransaction(() => {
        const inSession = session.getDatabase('setup_check').items;
        inSession.insertOne({ _id: 'first' });
        inSession.insertOne({ _id: 'second' });
      });
      const count = items.countDocuments();
      db.getSiblingDB('setup_check').dropDatabase();
      print(count);
    `;

    expect(exec('mongo', ['mongosh', '--quiet', '--eval', script])).toMatchObject({
      status: 0,
      stdout: '2',
    });
  });

  it.each([
    ['redis-identity', 'IDENTITY_REDIS_PASSWORD'],
    ['redis-gateway', 'GATEWAY_REDIS_PASSWORD'],
    ['redis-wallet', 'WALLET_REDIS_PASSWORD'],
    ['redis-rewards', 'REWARDS_REDIS_PASSWORD'],
  ])('NFR-G25 NFR-G31: %s requires its own password', (service, variable) => {
    const anonymous = exec(service, ['redis-cli', 'PING']);
    const authenticated = exec(service, ['redis-cli', '--no-auth-warning', 'PING'], {
      REDISCLI_AUTH: required(variable),
    });

    expect(anonymous.stdout).toMatch(/NOAUTH/);
    expect(authenticated.stdout).toBe('PONG');
  });

  it('NFR-G25: accepts RabbitMQ users only with the configured credentials', () => {
    const configured = exec('rabbitmq', [
      'rabbitmqctl',
      'authenticate_user',
      required('RABBITMQ_USER'),
      required('RABBITMQ_PASSWORD'),
    ]);
    const guest = exec('rabbitmq', ['rabbitmqctl', 'authenticate_user', 'guest', 'guest']);

    expect(configured.status).toBe(0);
    expect(guest.status).not.toBe(0);
  });
});
