export const SERVICE_NAMES = ['identity', 'purchases', 'wallet', 'rewards'] as const;

export type ServiceName = (typeof SERVICE_NAMES)[number];

export const API_PREFIX = '/api';
export const JWKS_PATH = '/.well-known/jwks.json';
export const LOGIN_PATH = '/api/auth/login';

const PREFIX_ROUTES: readonly { prefix: string; service: ServiceName }[] = [
  { prefix: '/api/auth', service: 'identity' },
  { prefix: '/api/purchases', service: 'purchases' },
  { prefix: '/api/wallet', service: 'wallet' },
  { prefix: '/api/rewards', service: 'rewards' },
];

// Logout authenticates with the refresh token in its body, so it must work with an expired access
// token.
const PUBLIC_ENDPOINTS: ReadonlySet<string> = new Set([
  'POST /api/auth/register',
  `POST ${LOGIN_PATH}`,
  'POST /api/auth/refresh',
  'POST /api/auth/logout',
  `GET ${JWKS_PATH}`,
]);

export interface ResolvedRoute {
  service: ServiceName;
  upstreamPath: string;
  isPublic: boolean;
}

export function resolveRoute(method: string, path: string): ResolvedRoute | undefined {
  const isPublic = PUBLIC_ENDPOINTS.has(`${method} ${path}`);
  if (path === JWKS_PATH) {
    return { service: 'identity', upstreamPath: JWKS_PATH, isPublic };
  }

  const route = PREFIX_ROUTES.find(
    ({ prefix }) => path === prefix || path.startsWith(`${prefix}/`),
  );
  if (route === undefined) {
    return undefined;
  }
  return { service: route.service, upstreamPath: path.slice(API_PREFIX.length), isPublic };
}

/**
 * Dot segments and encoded separators would let a path that matches one route reach another one
 * once the upstream normalizes it, for instance `/api/auth/login/..%2fme`.
 */
export function hasUnsafeSegment(path: string): boolean {
  return path.split('/').some((segment) => {
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return true;
    }
    return decoded === '.' || decoded === '..' || /[/\\]/.test(decoded);
  });
}
