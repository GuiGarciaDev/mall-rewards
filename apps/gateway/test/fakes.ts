import type {
  AccessTokenVerifier,
  RateLimitCounter,
  UpstreamClient,
  UpstreamRequest,
  UpstreamResponse,
  VerifiedUser,
  WarningLog,
} from '../src/application/ports';
import type { WindowUsage } from '../src/domain/rate-limit';

export { InMemoryRateLimitCounter } from '../src/infra/memory/in-memory-rate-limit.counter';
export { InMemoryRevocationStore } from '../src/infra/memory/in-memory-revocation.store';

export class FakeTokenVerifier implements AccessTokenVerifier {
  private readonly users = new Map<string, VerifiedUser>();

  accept(token: string, user: VerifiedUser): void {
    this.users.set(token, user);
  }

  verify(token: string): Promise<VerifiedUser> {
    const user = this.users.get(token);
    return user === undefined ? Promise.reject(new Error('invalid token')) : Promise.resolve(user);
  }
}

export class UnavailableRateLimitCounter implements RateLimitCounter {
  increment(): Promise<WindowUsage> {
    return Promise.reject(new Error('redis is down'));
  }
}

type Reply = UpstreamResponse | Error;

export class FakeUpstream implements UpstreamClient {
  readonly received: { request: UpstreamRequest; timeoutMs: number }[] = [];
  private readonly replies: Reply[] = [];

  reply(...replies: Reply[]): this {
    this.replies.push(...replies);
    return this;
  }

  send(request: UpstreamRequest, timeoutMs: number): Promise<UpstreamResponse> {
    this.received.push({ request, timeoutMs });
    const reply = this.replies.shift() ?? ok();
    return reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply);
  }
}

export function ok(body = '{}'): UpstreamResponse {
  return { status: 200, headers: { 'content-type': 'application/json' }, body: Buffer.from(body) };
}

export function status(code: number): UpstreamResponse {
  return { status: code, headers: {}, body: Buffer.alloc(0) };
}

export class RecordingLog implements WarningLog {
  readonly warnings: { context: Record<string, unknown>; message: string }[] = [];

  warn(context: Record<string, unknown>, message: string): void {
    this.warnings.push({ context, message });
  }
}
