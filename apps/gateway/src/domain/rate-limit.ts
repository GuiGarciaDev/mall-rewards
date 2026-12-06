import { LOGIN_PATH } from './routes';

export interface RateLimitRule {
  limit: number;
  windowMs: number;
}

export interface RateLimitPolicy {
  perClient: RateLimitRule;
  login: RateLimitRule;
}

export interface WindowUsage {
  count: number;
  resetInMs: number;
}

export type RateLimitDecision = { allowed: true } | { allowed: false; retryAfterSeconds: number };

export interface RateLimitBucket {
  key: string;
  rule: RateLimitRule;
}

export interface RateLimitSubject {
  method: string;
  path: string;
  clientIp: string;
  userId: string | undefined;
}

export function decide(rule: RateLimitRule, usage: WindowUsage): RateLimitDecision {
  if (usage.count <= rule.limit) {
    return { allowed: true };
  }
  return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(usage.resetInMs / 1000)) };
}

const IPV6_GROUPS = 8;
const PREFIX_GROUPS = 4;

/**
 * The address a client is counted by. An IPv6 client usually holds a whole /64, so counting each
 * of its addresses apart would give it billions of buckets.
 */
export function addressKey(address: string): string {
  if (!address.includes(':')) {
    return address;
  }
  const [unzoned] = address.toLowerCase().split('%') as [string];
  const [head, tail] = unzoned.split('::') as [string, string | undefined];
  const left = head === '' ? [] : head.split(':');
  const right = tail === undefined ? [] : tail.split(':');
  const zeros = Array.from({ length: IPV6_GROUPS - left.length - right.length }, () => '0');
  const prefix = [...left, ...zeros, ...right]
    .slice(0, PREFIX_GROUPS)
    .map((group) => group.replace(/^0+(?=.)/, ''));
  return `${prefix.join(':')}::/64`;
}

/** Authenticated callers are limited per user; anonymous ones per IP, login attempts also apart. */
export function bucketsFor(subject: RateLimitSubject, policy: RateLimitPolicy): RateLimitBucket[] {
  const client = addressKey(subject.clientIp);
  const buckets: RateLimitBucket[] = [
    {
      key: subject.userId === undefined ? `ip:${client}` : `user:${subject.userId}`,
      rule: policy.perClient,
    },
  ];
  if (subject.method === 'POST' && subject.path === LOGIN_PATH) {
    buckets.push({ key: `login:ip:${client}`, rule: policy.login });
  }
  return buckets;
}
