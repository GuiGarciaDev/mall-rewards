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

/** Authenticated callers are limited per user; anonymous ones per IP, login attempts also apart. */
export function bucketsFor(subject: RateLimitSubject, policy: RateLimitPolicy): RateLimitBucket[] {
  const buckets: RateLimitBucket[] = [
    {
      key: subject.userId === undefined ? `ip:${subject.clientIp}` : `user:${subject.userId}`,
      rule: policy.perClient,
    },
  ];
  if (subject.method === 'POST' && subject.path === LOGIN_PATH) {
    buckets.push({ key: `login:ip:${subject.clientIp}`, rule: policy.login });
  }
  return buckets;
}
