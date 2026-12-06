import { LATENCY_BUCKETS, type Metrics } from '@mall/observability';
import type { UpstreamClient, UpstreamRequest, UpstreamResponse } from '../../application/ports';

/**
 * Times every call to a service. The time is kept on the response, so the proxy can tell its own
 * overhead (NFR-GW05) apart from the service's.
 */
export class MeasuredUpstreamClient implements UpstreamClient {
  private readonly duration;

  constructor(
    private readonly inner: UpstreamClient,
    metrics: Metrics,
    private readonly now: () => number = () => performance.now(),
  ) {
    this.duration = metrics.histogram({
      name: 'gateway_upstream_request_duration_seconds',
      help: 'Duration of the calls from the gateway to each service, by status or failure.',
      labelNames: ['upstream', 'outcome'],
      buckets: LATENCY_BUCKETS,
    });
  }

  async send(request: UpstreamRequest, timeoutMs: number): Promise<UpstreamResponse> {
    const start = this.now();
    try {
      const response = await this.inner.send(request, timeoutMs);
      const elapsedMs = this.now() - start;
      this.duration.observe(
        { upstream: request.service, outcome: String(response.status) },
        elapsedMs / 1000,
      );
      return { ...response, elapsedMs };
    } catch (error) {
      this.duration.observe(
        { upstream: request.service, outcome: error instanceof Error ? error.name : 'Error' },
        (this.now() - start) / 1000,
      );
      throw error;
    }
  }
}
