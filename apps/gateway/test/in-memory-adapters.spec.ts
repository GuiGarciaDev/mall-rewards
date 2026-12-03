import { FixedClock } from '@mall/testing';
import { InMemoryRateLimitCounter } from '../src/infra/memory/in-memory-rate-limit.counter';
import { rateLimitCounterContract } from './contracts/rate-limit-counter.contract';

rateLimitCounterContract('InMemoryRateLimitCounter', () => {
  const clock = new FixedClock(new Date('2026-12-01T12:00:00.000Z'));
  const counter = new InMemoryRateLimitCounter(clock);
  return {
    counter: () => counter,
    endWindow: () => {
      clock.advanceBy(60_000);
      return Promise.resolve();
    },
  };
});
