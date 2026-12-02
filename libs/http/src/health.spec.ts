import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createLogger, MemoryDestination } from '@mall/logger';
import request from 'supertest';
import { checkReadiness, type HealthIndicator, HealthModule } from './health';

function indicator(name: string, check: () => Promise<void>): HealthIndicator {
  return { name, check };
}

const up = (name: string) => indicator(name, () => Promise.resolve());
const down = (name: string) =>
  indicator(name, () => Promise.reject(new Error(`${name} unreachable`)));
const hanging = (name: string) => indicator(name, () => new Promise<void>(() => undefined));
const optional = (base: HealthIndicator): HealthIndicator => ({ ...base, critical: false });

describe('checkReadiness', () => {
  it('NFR-G18: is ok when every indicator is up', async () => {
    await expect(
      checkReadiness([up('database'), up('redis')], 100, () => undefined),
    ).resolves.toEqual({ status: 'ok', checks: { database: 'up', redis: 'up' } });
  });

  it('NFR-G18: reports the failing indicator and notifies the failure', async () => {
    const failures: string[] = [];

    const report = await checkReadiness([up('database'), down('redis')], 100, (name, error) => {
      failures.push(`${name}: ${(error as Error).message}`);
    });

    expect(report).toEqual({ status: 'error', checks: { database: 'up', redis: 'down' } });
    expect(failures).toEqual(['redis: redis unreachable']);
  });

  it('NFR-G18: is degraded, not failing, when only a non-critical indicator is down', async () => {
    const failures: string[] = [];

    const report = await checkReadiness([up('database'), optional(down('redis'))], 100, (name) => {
      failures.push(name);
    });

    expect(report).toEqual({ status: 'degraded', checks: { database: 'up', redis: 'down' } });
    expect(failures).toEqual(['redis']);
  });

  it('NFR-G18: fails when a critical indicator is down, whatever the non-critical ones say', async () => {
    await expect(
      checkReadiness(
        [{ ...down('database'), critical: true }, optional(down('redis'))],
        100,
        () => undefined,
      ),
    ).resolves.toEqual({ status: 'error', checks: { database: 'down', redis: 'down' } });
  });

  it('NFR-G18: is ok when a non-critical indicator is up', async () => {
    await expect(checkReadiness([optional(up('redis'))], 100, () => undefined)).resolves.toEqual({
      status: 'ok',
      checks: { redis: 'up' },
    });
  });

  it('NFR-G18: marks an indicator that does not answer within the timeout as down', async () => {
    const failures: string[] = [];

    const report = await checkReadiness([hanging('database')], 20, (_name, error) => {
      failures.push((error as Error).message);
    });

    expect(report).toEqual({ status: 'error', checks: { database: 'down' } });
    expect(failures).toEqual(['health check timed out after 20ms']);
  });

  it('is ok with no indicators', async () => {
    await expect(checkReadiness([], 100, () => undefined)).resolves.toEqual({
      status: 'ok',
      checks: {},
    });
  });
});

describe('HealthModule', () => {
  let app: INestApplication | undefined;

  async function start(indicators: HealthIndicator[], destination = new MemoryDestination()) {
    const moduleRef = await Test.createTestingModule({
      imports: [
        HealthModule.register({
          useFactory: () => ({
            indicators,
            logger: createLogger({ service: 'sample', destination }),
            timeoutMs: 50,
          }),
        }),
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
    return app;
  }

  afterEach(async () => {
    await app?.close();
  });

  it('NFR-G18: /health/live answers 200 even when a dependency is down', async () => {
    const server = (await start([down('database')])).getHttpServer();

    const response = await request(server).get('/health/live');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok' });
  });

  it('NFR-G18: /health/ready answers 200 when every dependency is up', async () => {
    const server = (await start([up('database'), up('redis')])).getHttpServer();

    const response = await request(server).get('/health/ready');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok', checks: { database: 'up', redis: 'up' } });
  });

  it('NFR-G18: /health/ready answers 503 and logs when a dependency is down', async () => {
    const destination = new MemoryDestination();
    const server = (await start([up('database'), down('redis')], destination)).getHttpServer();

    const response = await request(server).get('/health/ready');

    expect(response.status).toBe(503);
    expect(response.body).toEqual({ status: 'error', checks: { database: 'up', redis: 'down' } });
    expect(destination.records()).toContainEqual(
      expect.objectContaining({ level: 'warn', message: 'readiness check failed', check: 'redis' }),
    );
  });

  it('NFR-G18: /health/ready answers 200 and stays ready when only a non-critical dependency is down', async () => {
    const destination = new MemoryDestination();
    const server = (
      await start([up('database'), optional(down('redis'))], destination)
    ).getHttpServer();

    const response = await request(server).get('/health/ready');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      status: 'degraded',
      checks: { database: 'up', redis: 'down' },
    });
    expect(destination.records()).toContainEqual(
      expect.objectContaining({ level: 'warn', message: 'readiness check failed', check: 'redis' }),
    );
  });

  it('uses a default timeout when none is configured', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        HealthModule.register({
          useFactory: () => ({
            indicators: [up('database')],
            logger: createLogger({ service: 'sample', level: 'silent' }),
          }),
        }),
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();

    const response = await request(app.getHttpServer()).get('/health/ready');

    expect(response.status).toBe(200);
  });
});
