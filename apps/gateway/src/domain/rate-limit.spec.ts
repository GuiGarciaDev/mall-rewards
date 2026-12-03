import { bucketsFor, decide, type RateLimitPolicy } from './rate-limit';

const policy: RateLimitPolicy = {
  perClient: { limit: 100, windowMs: 60_000 },
  login: { limit: 10, windowMs: 60_000 },
};

describe('decide', () => {
  it('NFR-GW01: allows the 100th request of a client in the window', () => {
    expect(decide(policy.perClient, { count: 100, resetInMs: 1_000 })).toEqual({ allowed: true });
  });

  it('NFR-GW01: rejects the 101st request of a client in the window', () => {
    expect(decide(policy.perClient, { count: 101, resetInMs: 42_000 })).toEqual({
      allowed: false,
      retryAfterSeconds: 42,
    });
  });

  it('NFR-GW01: allows the 10th login attempt and rejects the 11th', () => {
    expect(decide(policy.login, { count: 10, resetInMs: 1 })).toEqual({ allowed: true });
    expect(decide(policy.login, { count: 11, resetInMs: 59_001 })).toEqual({
      allowed: false,
      retryAfterSeconds: 60,
    });
  });

  it.each([
    [1, 1],
    [999, 1],
    [1_000, 1],
    [1_001, 2],
    [0, 1],
  ])('NFR-GW01: rounds %i ms left up to Retry-After %i s', (resetInMs, retryAfterSeconds) => {
    expect(decide(policy.login, { count: 11, resetInMs })).toEqual({
      allowed: false,
      retryAfterSeconds,
    });
  });
});

describe('bucketsFor', () => {
  it('NFR-GW01: limits an authenticated caller by user, wherever the request comes from', () => {
    expect(
      bucketsFor(
        { method: 'GET', path: '/api/auth/me', clientIp: '10.0.0.1', userId: 'user-1' },
        policy,
      ),
    ).toEqual([{ key: 'user:user-1', rule: policy.perClient }]);
  });

  it('NFR-GW01: limits an anonymous caller by IP', () => {
    expect(
      bucketsFor(
        { method: 'POST', path: '/api/auth/register', clientIp: '10.0.0.1', userId: undefined },
        policy,
      ),
    ).toEqual([{ key: 'ip:10.0.0.1', rule: policy.perClient }]);
  });

  it('NFR-GW01: adds the per-IP login bucket to login attempts', () => {
    expect(
      bucketsFor(
        { method: 'POST', path: '/api/auth/login', clientIp: '10.0.0.1', userId: undefined },
        policy,
      ),
    ).toEqual([
      { key: 'ip:10.0.0.1', rule: policy.perClient },
      { key: 'login:ip:10.0.0.1', rule: policy.login },
    ]);
  });

  it.each([
    ['GET', '/api/auth/login'],
    ['POST', '/api/auth/login/'],
    ['POST', '/api/auth/refresh'],
  ])('NFR-GW01: does not count %s %s as a login attempt', (method, path) => {
    expect(
      bucketsFor({ method, path, clientIp: '10.0.0.1', userId: undefined }, policy),
    ).toHaveLength(1);
  });
});
