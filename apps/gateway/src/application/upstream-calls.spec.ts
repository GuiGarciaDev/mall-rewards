import { FixedClock } from '@mall/testing';
import { FakeUpstream, ok, status } from '../../test/fakes';
import { CircuitOpenError, ServiceNotConfiguredError } from './errors';
import type { UpstreamClient, UpstreamResponse } from './ports';
import { UpstreamCalls } from './upstream-calls';

const call = { method: 'GET', pathAndQuery: '/wallet/me', headers: {}, body: undefined };

/** Holds each call until the test answers it. */
class HeldUpstream implements UpstreamClient {
  private answer: (response: UpstreamResponse) => void = () => undefined;

  send(): Promise<UpstreamResponse> {
    return new Promise((resolve) => {
      this.answer = resolve;
    });
  }

  respond(response: UpstreamResponse): void {
    this.answer(response);
  }
}

describe('UpstreamCalls', () => {
  let clock: FixedClock;

  const settings = {
    upstreams: { identity: 'http://identity:3001', wallet: 'http://wallet:3003' },
    circuitBreaker: { failureThreshold: 1, openDurationMs: 10_000 },
  };

  beforeEach(() => {
    clock = new FixedClock(new Date('2026-12-06T12:00:00.000Z'));
  });

  it('NFR-G17: reports every configured service closed before any call', () => {
    expect(new UpstreamCalls(settings, new FakeUpstream(), clock).circuitStates()).toEqual(
      new Map([
        ['identity', 'closed'],
        ['wallet', 'closed'],
      ]),
    );
  });

  it('NFR-G17: reports a failing service open, half-open during its probe, closed after it', async () => {
    const upstream = new HeldUpstream();
    const calls = new UpstreamCalls(settings, upstream, clock);
    const failing = calls.send('wallet', call, 1_000);
    upstream.respond(status(500));
    await failing;

    expect(calls.circuitStates().get('wallet')).toBe('open');
    expect(calls.circuitStates().get('identity')).toBe('closed');
    await expect(calls.send('wallet', call, 1_000)).rejects.toThrow(CircuitOpenError);

    clock.advanceBy(10_000);
    const probe = calls.send('wallet', call, 1_000);
    expect(calls.circuitStates().get('wallet')).toBe('half-open');
    upstream.respond(ok());
    await probe;
    expect(calls.circuitStates().get('wallet')).toBe('closed');
  });

  it('NFR-GW02: refuses a service that is not configured, without calling anything', async () => {
    const upstream = new FakeUpstream();

    await expect(
      new UpstreamCalls(settings, upstream, clock).send('rewards', call, 1_000),
    ).rejects.toThrow(ServiceNotConfiguredError);
    expect(upstream.received).toEqual([]);
  });
});
