import type { INestApplication } from '@nestjs/common';
import { Controller, Get, NotFoundException, Param } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { trace } from '@opentelemetry/api';
import express, { type NextFunction, type Request, type Response } from 'express';
import request from 'supertest';
import { httpMetrics, metricsEndpoint, routeOf, UNMATCHED_ROUTE, useMetrics } from './http-metrics';
import { Metrics } from './metrics';
import { isUntracedRequest, startTracing } from './tracing';

@Controller('items')
class ItemsController {
  @Get(':id')
  item(@Param('id') id: string): { id: string } {
    if (id === 'missing') {
      throw new NotFoundException();
    }
    return { id };
  }
}

/** The value of one series of the exposition, whatever the order of its labels. */
function sample(
  exposition: string,
  name: string,
  labels: Record<string, string>,
): number | undefined {
  const wanted = Object.entries(labels)
    .map(([label, value]) => `${label}="${value}"`)
    .sort()
    .join(',');
  for (const line of exposition.split('\n')) {
    const match = /^([a-z_]+)\{(.*)\} (\S+)$/.exec(line);
    if (match?.[1] === name && match[2]?.split(',').sort().join(',') === wanted) {
      return Number(match[3]);
    }
  }
  return undefined;
}

describe('isUntracedRequest', () => {
  it.each(['/health/live', '/health/ready', '/health', '/metrics', '/metrics?x=1'])(
    'NFR-G16: leaves %s out of traces and request metrics',
    (url) => {
      expect(isUntracedRequest(url)).toBe(true);
    },
  );

  it.each(['/api/purchases', '/healthz', '/metricsx', '/wallet/me', '/', undefined])(
    'NFR-G16: traces %s',
    (url) => {
      expect(isUntracedRequest(url)).toBe(false);
    },
  );
});

describe('startTracing', () => {
  it('NFR-G16: registers nothing without an OTLP endpoint', async () => {
    const tracing = startTracing('test', {});

    expect(tracing.enabled).toBe(false);
    await expect(tracing.shutdown()).resolves.toBeUndefined();
  });

  // The span is never ended, so shutting down has nothing to send to the unused port.
  it('NFR-G16: with an OTLP endpoint, registers a tracer that records spans', async () => {
    const tracing = startTracing('test', { OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:9' });

    expect(tracing.enabled).toBe(true);
    expect(trace.getTracer('test').startSpan('work').isRecording()).toBe(true);
    await expect(tracing.shutdown()).resolves.toBeUndefined();
  });

  it('NFR-G16: registers nothing when the SDK is disabled, even with an endpoint', () => {
    expect(
      startTracing('test', {
        OTEL_EXPORTER_OTLP_ENDPOINT: 'http://jaeger:4318',
        OTEL_SDK_DISABLED: 'true',
      }).enabled,
    ).toBe(false);
  });
});

describe('routeOf', () => {
  it('NFR-G17: is the route pattern under its base path', () => {
    expect(routeOf({ baseUrl: '/v1', route: { path: '/items/:id' } })).toBe('/v1/items/:id');
  });

  it('NFR-G17: is one label for every request no route matched', () => {
    expect(routeOf({ baseUrl: '', route: undefined })).toBe(UNMATCHED_ROUTE);
  });
});

describe('Metrics', () => {
  it('NFR-G17: labels every series with the service and collects the process metrics', async () => {
    const metrics = new Metrics('wallet');
    metrics.counter({ name: 'things_total', help: 'Things.', labelNames: ['kind'] }).inc({
      kind: 'a',
    });

    const exposition = await metrics.exposition();

    expect(sample(exposition, 'things_total', { service: 'wallet', kind: 'a' })).toBe(1);
    expect(exposition).toMatch(/^process_cpu_seconds_total\{service="wallet"\} /m);
    expect(metrics.contentType).toMatch(/^text\/plain; version=0\.0\.4/);
  });

  it('NFR-G17: two instances keep separate series of the same name', async () => {
    const first = new Metrics('one');
    const second = new Metrics('two');
    first.gauge({ name: 'depth', help: 'Depth.' }).set(3);
    second.gauge({ name: 'depth', help: 'Depth.' }).set(5);

    expect(sample(await first.exposition(), 'depth', { service: 'one' })).toBe(3);
    expect(sample(await second.exposition(), 'depth', { service: 'two' })).toBe(5);
  });

  it('NFR-G17: histograms count observations into their buckets', async () => {
    const metrics = new Metrics('svc');
    metrics
      .histogram({ name: 'latency_seconds', help: 'Latency.', buckets: [0.1, 1] })
      .observe(0.5);

    const exposition = await metrics.exposition();

    expect(sample(exposition, 'latency_seconds_bucket', { service: 'svc', le: '0.1' })).toBe(0);
    expect(sample(exposition, 'latency_seconds_bucket', { service: 'svc', le: '1' })).toBe(1);
  });
});

describe('httpMetrics and metricsEndpoint', () => {
  let app: INestApplication;
  let metrics: Metrics;
  let clock: bigint;

  beforeEach(async () => {
    metrics = new Metrics('svc');
    clock = 0n;
    const moduleRef = await Test.createTestingModule({
      controllers: [ItemsController],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.use(
      httpMetrics(metrics, () => {
        clock += 20_000_000n;
        return clock;
      }),
    );
    app.use('/metrics', metricsEndpoint(metrics));
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  it('NFR-G17: serves the exposition at GET /metrics in the Prometheus format', async () => {
    const response = await request(app.getHttpServer()).get('/metrics');

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toMatch(/^text\/plain; version=0\.0\.4/);
    expect(response.text).toMatch(/^# TYPE http_server_request_duration_seconds histogram$/m);
  });

  it('NFR-G17: records each request by route pattern and status, never by its path', async () => {
    await request(app.getHttpServer()).get('/items/1').expect(200);
    await request(app.getHttpServer()).get('/items/2').expect(200);
    await request(app.getHttpServer()).get('/items/missing').expect(404);
    await request(app.getHttpServer()).get('/nowhere/3').expect(404);

    const { text } = await request(app.getHttpServer()).get('/metrics');
    const series = (route: string, status: number) =>
      sample(text, 'http_server_request_duration_seconds_count', {
        service: 'svc',
        method: 'GET',
        route,
        status_code: String(status),
      });

    expect(series('/items/:id', 200)).toBe(2);
    expect(series('/items/:id', 404)).toBe(1);
    expect(series(UNMATCHED_ROUTE, 404)).toBe(1);
    expect(text).not.toMatch(/route="\/items\/1"/);
  });

  it('NFR-G17: measures the time between the request and the end of its response', async () => {
    await request(app.getHttpServer()).get('/items/1').expect(200);

    const { text } = await request(app.getHttpServer()).get('/metrics');
    const sum = sample(text, 'http_server_request_duration_seconds_sum', {
      service: 'svc',
      method: 'GET',
      route: '/items/:id',
      status_code: '200',
    });

    expect(sum).toBeCloseTo(0.02, 6);
  });

  it('NFR-G17: leaves other methods and paths under /metrics to the application', async () => {
    const posted = await request(app.getHttpServer()).post('/metrics');
    const nested = await request(app.getHttpServer()).get('/metrics/other');

    expect([posted.status, nested.status]).toEqual([404, 404]);
  });

  it('NFR-G17: leaves scrapes and health checks out of the request metrics', async () => {
    await request(app.getHttpServer()).get('/metrics');
    await request(app.getHttpServer()).get('/health/live');

    const { text } = await request(app.getHttpServer()).get('/metrics');

    expect(text).not.toMatch(/http_server_request_duration_seconds_count\{/);
  });
});

describe('metricsEndpoint without its registry', () => {
  it('NFR-G17: passes a failure to read the registry on to the error handler', async () => {
    const failing = Object.assign(new Metrics('svc'), {
      exposition: () => Promise.reject(new Error('registry unavailable')),
    });
    const app = express();
    app.use('/metrics', metricsEndpoint(failing));
    // Express tells an error handler by its four parameters.
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    app.use((error: Error, _request: Request, response: Response, _next: NextFunction) => {
      response.status(500).json({ error: error.message });
    });

    const response = await request(app).get('/metrics');

    expect(response.status).toBe(500);
    expect(response.body).toEqual({ error: 'registry unavailable' });
  });
});

describe('useMetrics', () => {
  it('NFR-G17: measures the application requests and serves the scrape', async () => {
    const metrics = new Metrics('svc');
    const moduleRef = await Test.createTestingModule({ controllers: [ItemsController] }).compile();
    const app = moduleRef.createNestApplication({ logger: false });
    useMetrics(app, metrics);
    await app.init();
    try {
      await request(app.getHttpServer()).get('/items/7').expect(200);

      const { text } = await request(app.getHttpServer()).get('/metrics').expect(200);

      expect(
        sample(text, 'http_server_request_duration_seconds_count', {
          service: 'svc',
          method: 'GET',
          route: '/items/:id',
          status_code: '200',
        }),
      ).toBe(1);
    } finally {
      await app.close();
    }
  });
});
