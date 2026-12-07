import type { NestExpressApplication } from '@nestjs/platform-express';
import { createLogger } from '@mall/logger';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { Redis } from 'ioredis';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type GatewayConfig, loadGatewayConfig } from '../src/infra/config';
import { createGatewayApp, type InfrastructureOverrides } from '../src/infra/create-app';
import { RATE_LIMIT_REDIS_OPTIONS } from '../src/infra/redis/redis-rate-limit.counter';

export interface ReceivedRequest {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  body: Buffer;
}

type Handler = (request: ReceivedRequest, response: ServerResponse) => void;

/** A real HTTP server standing in for a service behind the gateway. */
export class TestUpstream {
  readonly received: ReceivedRequest[] = [];
  private handler: Handler = (_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
  };
  private readonly server: Server;
  jwks: object | undefined;
  jwksFetches = 0;

  private constructor() {
    this.server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        // The gateway fetches the keys on its own schedule; leaving them out of `received` keeps
        // the counts of the tests exact.
        if (this.jwks !== undefined && request.url === '/.well-known/jwks.json') {
          this.jwksFetches += 1;
          response.writeHead(200, { 'content-type': 'application/json' });
          response.end(JSON.stringify(this.jwks));
          return;
        }
        const received = {
          method: request.method ?? '',
          url: request.url ?? '',
          headers: request.headers,
          body: Buffer.concat(chunks),
        };
        this.received.push(received);
        this.handler(received, response);
      });
    });
  }

  static async start(): Promise<TestUpstream> {
    const upstream = new TestUpstream();
    await new Promise<void>((resolve) => upstream.server.listen(0, '127.0.0.1', resolve));
    return upstream;
  }

  get url(): string {
    return `http://127.0.0.1:${String((this.server.address() as AddressInfo).port)}`;
  }

  respondWith(handler: Handler): void {
    this.handler = handler;
  }

  reset(): void {
    this.received.length = 0;
    this.respondWith((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
    });
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => {
      this.server.close(() => {
        resolve();
      });
    });
  }
}

/** A port nothing listens on: bound once by the OS, then released. */
export async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => {
    server.close(() => {
      resolve();
    });
  });
  return port;
}

export const ISSUER = 'mall-rewards-identity';
export const AUDIENCE = 'mall-rewards';

export interface TokenFactory {
  jwks: { keys: object[] };
  sign(
    userId: string,
    options?: { expiresInSeconds?: number; issuedAt?: Date; sessionId?: string; role?: string },
  ): Promise<string>;
}

export async function createTokenFactory(kid = 'test-key'): Promise<TokenFactory> {
  const { privateKey, publicKey } = await generateKeyPair('RS256', { extractable: true });
  const jwk = { ...(await exportJWK(publicKey)), kid, alg: 'RS256', use: 'sig' };
  return {
    jwks: { keys: [jwk] },
    sign: (userId, options = {}) => {
      const issuedAt = Math.floor((options.issuedAt ?? new Date()).getTime() / 1000);
      return new SignJWT({
        role: options.role ?? 'CUSTOMER',
        ...(options.sessionId === undefined ? {} : { sid: options.sessionId }),
      })
        .setProtectedHeader({ alg: 'RS256', kid })
        .setSubject(userId)
        .setIssuer(ISSUER)
        .setAudience(AUDIENCE)
        .setIssuedAt(issuedAt)
        .setExpirationTime(issuedAt + (options.expiresInSeconds ?? 900))
        .sign(privateKey);
    },
  };
}

/**
 * The gateway's Redis options, with a longer command timeout: with every integration suite running
 * containers in parallel, a 500 ms timeout makes the limiter fail open and the counts flaky.
 */
export function connectGatewayRedis(url: string): Promise<Redis> {
  return connectRedis(url, { ...RATE_LIMIT_REDIS_OPTIONS, commandTimeout: 5_000 });
}

export async function connectRedis(
  url: string,
  options: {
    enableOfflineQueue?: boolean;
    maxRetriesPerRequest?: number;
    commandTimeout?: number;
  } = {},
): Promise<Redis> {
  const redis = new Redis(url, options);
  await new Promise<void>((resolve, reject) => {
    redis.once('ready', resolve);
    redis.once('error', reject);
  });
  return redis;
}

/** Nothing listens there: the gateway runs without revocations, as when the broker is away. */
export const NO_BROKER_URL = 'amqp://guest:guest@127.0.0.1:1';

export function testConfig(env: Record<string, string>): GatewayConfig {
  return loadGatewayConfig({ LOG_LEVEL: 'silent', GATEWAY_RABBITMQ_URL: NO_BROKER_URL, ...env });
}

export async function startGateway(
  config: GatewayConfig,
  overrides: InfrastructureOverrides = {},
): Promise<{ app: NestExpressApplication; url: string }> {
  const app = await createGatewayApp(config, {
    logger: createLogger({ service: 'gateway', level: 'silent' }),
    ...overrides,
  });
  await app.listen(0, '127.0.0.1');
  const { port } = app.getHttpServer().address() as AddressInfo;
  return { app, url: `http://127.0.0.1:${String(port)}` };
}
