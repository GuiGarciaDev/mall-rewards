import { EventuallyTimeoutError } from './eventually';
import { outsideRateLimit } from './outside-rate-limit';

function responses(...statuses: number[]) {
  const sent: number[] = [];
  const send = () => {
    const status = statuses[Math.min(sent.length, statuses.length - 1)] ?? 500;
    sent.push(status);
    return Promise.resolve(new Response(null, { status }));
  };
  return { send, sent };
}

describe('outsideRateLimit', () => {
  it('sends again while the answer is 429 and returns the first other answer', async () => {
    const { send, sent } = responses(429, 429, 201);

    const response = await outsideRateLimit(send, { timeoutMs: 1_000, intervalMs: 1 });

    expect(response.status).toBe(201);
    expect(sent).toEqual([429, 429, 201]);
  });

  it('returns any answer other than 429 at once, errors included', async () => {
    const { send, sent } = responses(401);

    await expect(
      outsideRateLimit(send, { timeoutMs: 1_000, intervalMs: 1 }),
    ).resolves.toHaveProperty('status', 401);
    expect(sent).toEqual([401]);
  });

  it('gives up once the wait is over', async () => {
    const { send } = responses(429);

    await expect(outsideRateLimit(send, { timeoutMs: 20, intervalMs: 5 })).rejects.toThrow(
      EventuallyTimeoutError,
    );
  });
});
