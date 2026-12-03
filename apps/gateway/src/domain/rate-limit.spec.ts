import { addressKey, bucketsFor, decide, type RateLimitPolicy } from './rate-limit';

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

describe('addressKey', () => {
  it('NFR-GW07: keeps an IPv4 address as it is', () => {
    expect(addressKey('203.0.113.9')).toBe('203.0.113.9');
    expect(addressKey('unknown')).toBe('unknown');
  });

  it('NFR-GW07: keys an IPv6 address by its /64 prefix, since one client holds the whole prefix', () => {
    expect(addressKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toBe('2001:db8:1:2::/64');
    expect(addressKey('2001:db8:1:2::1')).toBe('2001:db8:1:2::/64');
    expect(addressKey('2001:db8:1:2:ffff:ffff:ffff:ffff')).toBe('2001:db8:1:2::/64');
  });

  it('NFR-GW07: tells apart addresses whose /64 prefixes differ by one bit', () => {
    expect(addressKey('2001:db8:1:3::1')).toBe('2001:db8:1:3::/64');
  });

  it('NFR-GW07: expands compressed zeros on either side of the prefix', () => {
    expect(addressKey('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(addressKey('::1')).toBe('0:0:0:0::/64');
    expect(addressKey('fe80::')).toBe('fe80:0:0:0::/64');
    expect(addressKey('2001:db8:1:2:3::')).toBe('2001:db8:1:2::/64');
    expect(addressKey('::a:b:c:d:e')).toBe('0:0:0:a::/64');
    expect(addressKey('1::a:b:c:d:e')).toBe('1:0:0:a::/64');
  });

  it('NFR-GW07: writes the same prefix the same way, whatever the spelling', () => {
    expect(addressKey('2001:0DB8:0001:0002::1')).toBe('2001:db8:1:2::/64');
    expect(addressKey('fe80::1%eth0')).toBe('fe80:0:0:0::/64');
  });

  it('NFR-GW07: limits anonymous requests and logins of one IPv6 /64 together', () => {
    expect(
      bucketsFor(
        { method: 'POST', path: '/api/auth/login', clientIp: '2001:db8:1:2::9', userId: undefined },
        policy,
      ).map((bucket) => bucket.key),
    ).toEqual(['ip:2001:db8:1:2::/64', 'login:ip:2001:db8:1:2::/64']);
  });
});
