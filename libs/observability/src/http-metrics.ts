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

/** NFR-G17: `GET /metrics` in the Prometheus text format. */
export function metricsEndpoint(metrics: Metrics): RequestHandler {
  return (request: Request, response: Response, next: NextFunction) => {
    if (request.method !== 'GET' || request.path !== '/') {
      next();
      return;
    }
    metrics.exposition().then(
      (exposition) => {
        response.setHeader('Content-Type', metrics.contentType);
        response.end(exposition);
      },
      (error: unknown) => {
        next(error);
      },
    );
  };
}

export interface MiddlewareHost {
  use(...handlers: unknown[]): unknown;
}

/**
 * Measures every request and serves the scrape, both ahead of the application's routes. Called
 * before the application is initialized, like the other global middleware.
 */
export function useMetrics(app: MiddlewareHost, metrics: Metrics): void {
  app.use(httpMetrics(metrics));
  app.use('/metrics', metricsEndpoint(metrics));
}
