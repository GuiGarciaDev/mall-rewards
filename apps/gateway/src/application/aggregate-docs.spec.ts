import { FixedClock } from '@mall/testing';
import { FakeUpstream, RecordingLog } from '../../test/fakes';
import { type ApiDocument, UNAVAILABLE_SERVICES_FIELD } from '../domain/api-docs';
import { AggregateDocs } from './aggregate-docs';
import { UpstreamTimeoutError } from './errors';
import type { UpstreamResponse } from './ports';
import { UpstreamCalls } from './upstream-calls';

const gateway = { openapi: '3.0.0', info: { title: 'API', version: '1' }, paths: {} };

function document(path: string): UpstreamResponse {
  return {
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: Buffer.from(JSON.stringify({ paths: { [path]: { get: {} } } })),
  };
}

const pathsOf = (document: ApiDocument) => Object.keys(document.paths ?? {});

describe('AggregateDocs', () => {
  let clock: FixedClock;
  let upstream: FakeUpstream;
  let log: RecordingLog;

  function useCase(): AggregateDocs {
    return new AggregateDocs(
      new UpstreamCalls(
        {
          upstreams: { purchases: 'http://purchases:3002', wallet: 'http://wallet:3003' },
          circuitBreaker: { failureThreshold: 5, openDurationMs: 30_000 },
        },
        upstream,
        clock,
      ),
      { services: ['purchases', 'wallet'], timeoutMs: 3_000, cacheMs: 60_000 },
      clock,
      log,
    );
  }

  beforeEach(() => {
    clock = new FixedClock(new Date('2026-12-06T12:00:00.000Z'));
    upstream = new FakeUpstream();
    log = new RecordingLog();
  });

  it("FR-GW07: reads each service's document at /docs/json and merges them", async () => {
    upstream.reply(document('/purchases'), document('/wallet/me'));

    const merged = await useCase().execute(gateway);

    expect(pathsOf(merged)).toEqual(['/api/purchases', '/api/wallet/me']);
    expect(upstream.received.map(({ request, timeoutMs }) => [request, timeoutMs])).toEqual([
      [
        {
          service: 'purchases',
          baseUrl: 'http://purchases:3002',
          method: 'GET',
          pathAndQuery: '/docs/json',
          headers: { accept: 'application/json' },
          body: undefined,
        },
        3_000,
      ],
      [
        {
          service: 'wallet',
          baseUrl: 'http://wallet:3003',
          method: 'GET',
          pathAndQuery: '/docs/json',
          headers: { accept: 'application/json' },
          body: undefined,
        },
        3_000,
      ],
    ]);
  });

  const failed = (error: unknown) => ({ service: 'wallet', err: error });
  const timeout = new UpstreamTimeoutError('wallet');

  it.each([
    ['fails', timeout, failed(timeout), 'service documentation unavailable'],
    [
      'answers 503',
      { status: 503, headers: {}, body: Buffer.alloc(0) },
      { service: 'wallet', status: 503 },
      'service documentation unavailable',
    ],
    [
      'answers what is not JSON',
      { status: 200, headers: {}, body: Buffer.from('<html>') },
      failed(expect.any(SyntaxError)),
      'service documentation unavailable',
    ],
    [
      'answers a list',
      { status: 200, headers: {}, body: Buffer.from('[]') },
      { service: 'wallet' },
      'service documentation unavailable: not a document',
    ],
    [
      'answers null',
      { status: 200, headers: {}, body: Buffer.from('null') },
      { service: 'wallet' },
      'service documentation unavailable: not a document',
    ],
  ])(
    'FR-GW07: a service that %s is listed as unavailable',
    async (_case, reply, context, message) => {
      upstream.reply(document('/purchases'), reply);

      const merged = await useCase().execute(gateway);

      expect(pathsOf(merged)).toEqual(['/api/purchases']);
      expect(merged[UNAVAILABLE_SERVICES_FIELD]).toEqual(['wallet']);
      expect(log.warnings).toEqual([{ context, message }]);
    },
  );

  it('FR-GW07: reuses a complete document until it is a minute old', async () => {
    upstream.reply(document('/purchases'), document('/wallet/me'));
    const docs = useCase();
    const first = await docs.execute(gateway);

    clock.advanceBy(59_999);
    await expect(docs.execute(gateway)).resolves.toBe(first);
    expect(upstream.received).toHaveLength(2);

    clock.advanceBy(1);
    await docs.execute(gateway);
    expect(upstream.received).toHaveLength(4);
  });

  it('FR-GW07: builds an incomplete document again on the next request', async () => {
    upstream.reply(document('/purchases'), new UpstreamTimeoutError('wallet'));
    const docs = useCase();
    await docs.execute(gateway);

    upstream.reply(document('/purchases'), document('/wallet/me'));
    const second = await docs.execute(gateway);

    expect(upstream.received).toHaveLength(4);
    expect(second).not.toHaveProperty(UNAVAILABLE_SERVICES_FIELD);
  });
});
