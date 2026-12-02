import { hasUnsafeSegment, resolveRoute } from './routes';

describe('resolveRoute', () => {
  it.each([
    ['/api/auth/me', 'identity', '/auth/me'],
    ['/api/auth', 'identity', '/auth'],
    ['/api/purchases/123/items', 'purchases', '/purchases/123/items'],
    ['/api/wallet/balance', 'wallet', '/wallet/balance'],
    ['/api/rewards', 'rewards', '/rewards'],
    ['/.well-known/jwks.json', 'identity', '/.well-known/jwks.json'],
  ])('FR-GW01: routes %s to %s at %s', (path, service, upstreamPath) => {
    expect(resolveRoute('GET', path)).toMatchObject({ service, upstreamPath });
  });

  it.each([
    ['a prefix without a segment boundary', '/api/authx'],
    ['a prefix continued by another word', '/api/wallets/1'],
    ['an unknown prefix', '/api/admin/users'],
    ['the bare API prefix', '/api'],
    ['a path outside the API', '/auth/login'],
    ['an upper-case prefix', '/API/auth/login'],
    ['a path below the JWKS document', '/.well-known/jwks.json/x'],
  ])('FR-GW01: does not route %s', (_case, path) => {
    expect(resolveRoute('GET', path)).toBeUndefined();
  });

  it.each([
    ['POST', '/api/auth/register'],
    ['POST', '/api/auth/login'],
    ['POST', '/api/auth/refresh'],
    ['POST', '/api/auth/logout'],
    ['GET', '/.well-known/jwks.json'],
  ])('FR-GW02: %s %s is public', (method, path) => {
    expect(resolveRoute(method, path)?.isPublic).toBe(true);
  });

  it.each([
    ['GET', '/api/auth/me'],
    ['POST', '/api/auth/logout-all'],
    ['GET', '/api/auth/login'],
    ['POST', '/api/auth/login/'],
    ['POST', '/api/auth/login/extra'],
    ['POST', '/.well-known/jwks.json'],
    ['GET', '/api/purchases'],
    ['POST', '/api/wallet/redeem'],
    ['GET', '/api/rewards'],
  ])('FR-GW02: %s %s is protected', (method, path) => {
    expect(resolveRoute(method, path)?.isPublic).toBe(false);
  });
});

describe('hasUnsafeSegment', () => {
  it.each([
    ['a parent segment', '/api/auth/login/../me'],
    ['a current segment', '/api/auth/./me'],
    ['an encoded parent segment', '/api/auth/login/%2e%2e/me'],
    ['a mixed-case encoded parent segment', '/api/auth/%2E./me'],
    ['an encoded slash', '/api/auth/login%2f..%2fme'],
    ['an encoded backslash', '/api/auth/login%5cme'],
    ['a malformed escape', '/api/auth/%E0%A4%A'],
  ])('FR-GW01: flags %s', (_case, path) => {
    expect(hasUnsafeSegment(path)).toBe(true);
  });

  it.each([
    ['a regular path', '/api/auth/me'],
    ['dots inside a segment', '/api/rewards/v1.2/..hidden'],
    ['an encoded space', '/api/rewards/gift%20card'],
    ['an empty segment', '/api//auth'],
  ])('FR-GW01: accepts %s', (_case, path) => {
    expect(hasUnsafeSegment(path)).toBe(false);
  });
});
