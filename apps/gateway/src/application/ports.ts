import type { WindowUsage } from '../domain/rate-limit';
import type { Revocations } from '../domain/revocation';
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
  /** How long the service took, as the client measured it; the rest is the gateway's own time. */
  elapsedMs?: number;
}

/** Throws `UpstreamTimeoutError` or `UpstreamUnreachableError` when no response arrives. */
export interface UpstreamClient {
  send(request: UpstreamRequest, timeoutMs: number): Promise<UpstreamResponse>;
}

export interface VerifiedUser {
  id: string;
  role: string;
  sessionId: string | null;
  issuedAt: Date;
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

/** The gateway's denylist of revoked sessions, fed by Identity's events (NFR-GW08). */
export interface RevocationStore {
  find(userId: string, sessionId: string | null): Promise<Revocations>;
  denySession(sessionId: string, until: Date): Promise<void>;
  /** Keeps the latest `revokedAt` of the user: an older or repeated one changes nothing. */
  denyIssuedBefore(userId: string, revokedAt: Date, until: Date): Promise<void>;
}
