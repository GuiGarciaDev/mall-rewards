import type { WindowUsage } from '../domain/rate-limit';
import type { ServiceName } from '../domain/routes';

export type Headers = Readonly<Record<string, string | readonly string[] | undefined>>;

export interface GatewayRequest {
  method: string;
  path: string;
  /** The raw query string including its leading `?`, or an empty string. */
  query: string;
  headers: Headers;
  body: Buffer | undefined;
  clientIp: string;
}

export interface UpstreamRequest {
  service: ServiceName;
  baseUrl: string;
  method: string;
  pathAndQuery: string;
  headers: Headers;
  body: Buffer | undefined;
}

export interface UpstreamResponse {
  status: number;
  headers: Headers;
  body: Buffer;
}

/** Throws `UpstreamTimeoutError` or `UpstreamUnreachableError` when no response arrives. */
export interface UpstreamClient {
  send(request: UpstreamRequest, timeoutMs: number): Promise<UpstreamResponse>;
}

export interface VerifiedUser {
  id: string;
  role: string;
}

/** Rejects when the token is invalid, expired or signed by an unknown key. */
export interface AccessTokenVerifier {
  verify(token: string): Promise<VerifiedUser>;
}

/** Counts a hit in the window of `key`, starting the window on its first hit. */
export interface RateLimitCounter {
  increment(key: string, windowMs: number): Promise<WindowUsage>;
}

export interface WarningLog {
  warn(context: Record<string, unknown>, message: string): void;
}
