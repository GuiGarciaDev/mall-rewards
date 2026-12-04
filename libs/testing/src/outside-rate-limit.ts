import { eventually, type EventuallyOptions } from './eventually';

/** One fixed window of the gateway's limits (a minute), with a margin. */
const RATE_LIMIT_WAIT: EventuallyOptions = { timeoutMs: 65_000, intervalMs: 2_000 };

/**
 * Sends a request again while it is refused with 429. Every E2E file reaches the gateway from the
 * same address, so their logins add up against one limit of 10 a minute. A refused request never
 * reached a service, so sending it again is safe, and the gateway's fixed window resets within a
 * minute.
 */
export function outsideRateLimit(
  send: () => Promise<Response>,
  options: EventuallyOptions = RATE_LIMIT_WAIT,
): Promise<Response> {
  return eventually(async () => {
    const response = await send();
    if (response.status === 429) {
      await response.body?.cancel();
      throw new Error('the request was rate limited (429)');
    }
    return response;
  }, options);
}
