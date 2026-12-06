import { randomUUID } from 'node:crypto';
import type { BalanceCache } from '../../src/application/ports';

/** Run against the in-memory cache and the Redis one, so the fake cannot drift. */
export function balanceCacheContract(name: string, harness: () => Promise<BalanceCache>) {
  describe(`${name} (balance cache contract)`, () => {
    let cache: BalanceCache;
    let customerId: string;

    beforeEach(async () => {
      cache = await harness();
      customerId = randomUUID();
    });

    it('NFR-WA04: misses, then returns what was put', async () => {
      await expect(cache.get(customerId)).resolves.toBeNull();

      await cache.put({ customerId, balance: 120, version: 3 });

      await expect(cache.get(customerId)).resolves.toEqual({
        customerId,
        balance: 120,
        version: 3,
      });
      await expect(cache.get(randomUUID())).resolves.toBeNull();
    });

    it('ADR 0018: a newer version replaces the balance; the same or an older one does not', async () => {
      await cache.put({ customerId, balance: 120, version: 3 });

      await cache.put({ customerId, balance: 90, version: 2 });
      await cache.put({ customerId, balance: 80, version: 3 });
      await expect(cache.get(customerId)).resolves.toEqual({
        customerId,
        balance: 120,
        version: 3,
      });

      await cache.put({ customerId, balance: 0, version: 4 });
      await expect(cache.get(customerId)).resolves.toEqual({ customerId, balance: 0, version: 4 });
    });

    it('ADR 0018: an empty wallet of version 0 is cached, and its first entry replaces it', async () => {
      await cache.put({ customerId, balance: 0, version: 0 });
      await expect(cache.get(customerId)).resolves.toEqual({ customerId, balance: 0, version: 0 });

      await cache.put({ customerId, balance: 10, version: 1 });
      await expect(cache.get(customerId)).resolves.toEqual({ customerId, balance: 10, version: 1 });
    });
  });
}
