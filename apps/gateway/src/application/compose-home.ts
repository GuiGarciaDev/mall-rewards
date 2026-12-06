import type { ServiceName } from '../domain/routes';
import { ForbiddenError } from './errors';
import type { Headers, WarningLog } from './ports';
import type { GuardedRequest, RequestGuard } from './request-guard';
import type { UpstreamCalls } from './upstream-calls';

export const HOME_PATH = '/api/me/home';

/** How many purchases and rewards the home shows. */
export const HOME_LIST_SIZE = 5;

export type HomeSection<T> = { available: true; data: T } | { available: false };

export interface Home {
  balance: HomeSection<unknown>;
  recentPurchases: HomeSection<unknown[]>;
  featuredRewards: HomeSection<unknown[]>;
}

interface SectionSource {
  service: ServiceName;
  pathAndQuery: string;
  /** The part of the service's answer the section shows, or undefined when it is not usable. */
  select: (body: unknown) => unknown;
}

const items = (body: unknown): unknown[] | undefined => {
  const value =
    typeof body === 'object' && body !== null ? (body as { items?: unknown }).items : null;
  return Array.isArray(value) ? value : undefined;
};

const wholeObject = (body: unknown): unknown =>
  typeof body === 'object' && body !== null && !Array.isArray(body) ? body : undefined;

// The catalog is ordered cheapest first: what a customer can redeem soonest is what is featured.
const SOURCES: { [K in keyof Home]: SectionSource } = {
  balance: { service: 'wallet', pathAndQuery: '/wallet/me', select: wholeObject },
  recentPurchases: {
    service: 'purchases',
    pathAndQuery: `/purchases?page=1&pageSize=${String(HOME_LIST_SIZE)}`,
    select: items,
  },
  featuredRewards: {
    service: 'rewards',
    pathAndQuery: `/rewards/catalog?page=1&pageSize=${String(HOME_LIST_SIZE)}`,
    select: items,
  },
};

export interface HomeSettings {
  /** Shorter than the proxy's timeout: a slow section must not hold the whole page. */
  sectionTimeoutMs: number;
}

/**
 * FR-GW05, FR-GW06. The customer's home in one request: the three sections are asked for at once,
 * each with the customer's own token, and one that fails is flagged unavailable instead of failing
 * the page.
 */
export class ComposeHome {
  constructor(
    private readonly guard: RequestGuard,
    private readonly calls: UpstreamCalls,
    private readonly settings: HomeSettings,
    private readonly log: WarningLog,
  ) {}

  async execute(request: GuardedRequest): Promise<Home> {
    const user = await this.guard.admit(request, false);
    if (user.role !== 'CUSTOMER') {
      throw new ForbiddenError('Only customers have a home.');
    }
    const headers = forwardedHeaders(request.headers);
    const [balance, recentPurchases, featuredRewards] = await Promise.all([
      this.section('balance', headers),
      this.section('recentPurchases', headers),
      this.section('featuredRewards', headers),
    ]);
    return {
      balance,
      recentPurchases: recentPurchases as HomeSection<unknown[]>,
      featuredRewards: featuredRewards as HomeSection<unknown[]>,
    };
  }

  private async section(name: keyof Home, headers: Headers): Promise<HomeSection<unknown>> {
    const source = SOURCES[name];
    const context = { section: name, service: source.service };
    try {
      const response = await this.calls.send(
        source.service,
        { method: 'GET', pathAndQuery: source.pathAndQuery, headers, body: undefined },
        this.settings.sectionTimeoutMs,
      );
      if (response.status !== 200) {
        this.log.warn({ ...context, status: response.status }, 'home section unavailable');
        return { available: false };
      }
      const data = source.select(JSON.parse(response.body.toString('utf8')));
      if (data === undefined) {
        this.log.warn(context, 'home section unavailable: unexpected answer');
        return { available: false };
      }
      return { available: true, data };
    } catch (error) {
      this.log.warn({ ...context, err: error }, 'home section unavailable');
      return { available: false };
    }
  }
}

/** The sections are GETs without a body: the headers of the client's own body are not sent. */
function forwardedHeaders(headers: Headers): Headers {
  const forwarded = Object.fromEntries(
    Object.entries(headers).filter(([name]) => !BODY_HEADERS.has(name)),
  );
  return { ...forwarded, accept: 'application/json' };
}

const BODY_HEADERS = new Set(['content-type', 'content-length']);
