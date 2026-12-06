import type { Metrics } from '@mall/observability';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

const RECEIVED_AT = 'gatewayReceivedAt';

/** Fine buckets around the 20 ms target of NFR-GW05. */
const OVERHEAD_BUCKETS = [0.0005, 0.001, 0.002, 0.005, 0.01, 0.015, 0.02, 0.03, 0.05, 0.1, 0.25];

/**
 * NFR-GW05: the time a proxied request spends in the gateway itself, from its arrival to the
 * response, less the time the service took.
 */
export class ProxyOverhead {
  private readonly overhead;

  constructor(
    metrics: Metrics,
    private readonly now: () => number = () => performance.now(),
  ) {
    this.overhead = metrics.histogram({
      name: 'gateway_proxy_overhead_seconds',
      help: 'Time a proxied request spends in the gateway, excluding the service it is sent to.',
      buckets: OVERHEAD_BUCKETS,
    });
  }

  /** The first middleware: marks when the request arrived. */
  arrival(): RequestHandler {
    return (_request: Request, response: Response, next: NextFunction) => {
      response.locals[RECEIVED_AT] = this.now();
      next();
    };
  }

  record(response: Response, upstreamMs: number | undefined): void {
    const receivedAt = response.locals[RECEIVED_AT] as number | undefined;
    if (receivedAt !== undefined && upstreamMs !== undefined) {
      this.overhead.observe(Math.max(0, this.now() - receivedAt - upstreamMs) / 1000);
    }
  }
}
