import { Controller, type DynamicModule, Get, Inject, Module, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { LATENCY_BUCKETS, type Metrics } from './metrics';
import { isUntracedRequest } from './tracing';

/** The label of a request no route matched: one series for all of them, whatever the path. */
export const UNMATCHED_ROUTE = 'unmatched';

export function routeOf(request: Pick<Request, 'baseUrl' | 'route'>): string {
  const path = (request.route as { path?: unknown } | undefined)?.path;
  return typeof path === 'string' ? `${request.baseUrl}${path}` : UNMATCHED_ROUTE;
}

/**
 * RED metrics of every request, labelled by the route pattern instead of the path, so ids in paths
 * never become new series. Health checks and scrapes are left out.
 */
export function httpMetrics(metrics: Metrics, now: () => bigint = () => process.hrtime.bigint()) {
  const duration = metrics.histogram({
    name: 'http_server_request_duration_seconds',
    help: 'Duration of the HTTP requests served, by route pattern and status code.',
    labelNames: ['method', 'route', 'status_code'],
    buckets: LATENCY_BUCKETS,
  });
  const handler: RequestHandler = (request: Request, response: Response, next: NextFunction) => {
    if (isUntracedRequest(request.originalUrl)) {
      next();
      return;
    }
    const start = now();
    response.once('finish', () => {
      duration.observe(
        {
          method: request.method,
          route: routeOf(request),
          status_code: String(response.statusCode),
        },
        Number(now() - start) / 1e9,
      );
    });
    next();
  };
  return handler;
}

const METRICS = Symbol('METRICS');

@ApiExcludeController()
@Controller('metrics')
class MetricsController {
  constructor(@Inject(METRICS) private readonly metrics: Metrics) {}

  @Get()
  async scrape(@Res() response: Response): Promise<void> {
    const exposition = await this.metrics.exposition();
    response.setHeader('Content-Type', this.metrics.contentType);
    response.end(exposition);
  }
}

/** NFR-G17: `GET /metrics` in the Prometheus text format. */
@Module({})
export class MetricsModule {
  static register(metrics: Metrics): DynamicModule {
    return {
      module: MetricsModule,
      controllers: [MetricsController],
      providers: [{ provide: METRICS, useValue: metrics }],
    };
  }
}
