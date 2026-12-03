import { CORRELATION_ID_HEADER } from '@mall/http';
import type { IncomingHttpHeaders } from 'node:http';
import type { Headers } from '../../application/ports';

// RFC 9110 section 7.6.1: connection-specific headers apply to a single hop and are not forwarded.
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

// Rewritten by the gateway: the client cannot choose the address the services see, and the body
// length is recomputed by Node from the buffered body.
const REPLACED_ON_REQUEST = new Set([
  'host',
  'content-length',
  CORRELATION_ID_HEADER,
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'forwarded',
]);

const REPLACED_ON_RESPONSE = new Set(['content-length', CORRELATION_ID_HEADER, 'x-powered-by']);

export interface ForwardingContext {
  correlationId: string;
  clientIp: string;
  host: string | undefined;
  protocol: string;
}

export function upstreamRequestHeaders(
  incoming: IncomingHttpHeaders,
  context: ForwardingContext,
): Headers {
  const headers: Record<string, string | string[] | undefined> = {};
  const listedInConnection = connectionTokens(incoming.connection);
  for (const [name, value] of Object.entries(incoming)) {
    if (!HOP_BY_HOP.has(name) && !REPLACED_ON_REQUEST.has(name) && !listedInConnection.has(name)) {
      headers[name] = value;
    }
  }
  headers[CORRELATION_ID_HEADER] = context.correlationId;
  headers['x-forwarded-for'] = context.clientIp;
  headers['x-forwarded-proto'] = context.protocol;
  if (context.host !== undefined) {
    headers['x-forwarded-host'] = context.host;
  }
  return headers;
}

export function clientResponseHeaders(upstream: Headers): Record<string, string | string[]> {
  const headers: Record<string, string | string[]> = {};
  const listedInConnection = connectionTokens(upstream['connection']);
  for (const [name, value] of Object.entries(upstream)) {
    if (
      value !== undefined &&
      !HOP_BY_HOP.has(name) &&
      !REPLACED_ON_RESPONSE.has(name) &&
      !listedInConnection.has(name)
    ) {
      headers[name] = typeof value === 'string' ? value : [...value];
    }
  }
  return headers;
}

function connectionTokens(value: string | readonly string[] | undefined): Set<string> {
  const joined = typeof value === 'string' ? value : (value ?? []).join(',');
  return new Set(
    joined
      .split(',')
      .map((token) => token.trim().toLowerCase())
      .filter((token) => token !== ''),
  );
}
