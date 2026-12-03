import type { LoginAttemptStore } from '../../src/application/ports';
import { LoginThrottle } from '../../src/domain/login-throttle';

// The Redis implementation expires keys at these times, so they must be in the future.
const NOW = new Date();

export function throttle(failures: number, nextAttemptOffsetMs = 0): LoginThrottle {
  return LoginThrottle.restore({
    failures,
    nextAttemptAt: new Date(NOW.getTime() + nextAttemptOffsetMs),
    expiresAt: new Date(NOW.getTime() + 15 * 60 * 1000),
  });
}

/** Shared by the in-memory fake and the Redis store. */
export function loginAttemptStoreContract(create: () => Promise<LoginAttemptStore>): void {
  let store: LoginAttemptStore;

  beforeEach(async () => {
    store = await create();
  });

  it('FR-ID11: finds nothing for a key never attempted', async () => {
    await expect(store.find('key-1')).resolves.toBeNull();
  });

  it('FR-ID11: stores the first state only while nothing is stored, and finds it whole', async () => {
    await expect(store.replace('key-1', null, throttle(1))).resolves.toBe(true);
    await expect(store.replace('key-1', null, throttle(1))).resolves.toBe(false);

    expect((await store.find('key-1'))?.toProps()).toEqual(throttle(1).toProps());
  });

  it('FR-ID11: replaces the state only when it is still the expected one', async () => {
    await store.replace('key-1', null, throttle(1));

    await expect(store.replace('key-1', throttle(1), throttle(2))).resolves.toBe(true);
    await expect(store.replace('key-1', throttle(1), throttle(3, 1_000))).resolves.toBe(false);
    await expect(store.find('key-1')).resolves.toMatchObject({ failures: 2 });
  });

  it('FR-ID11: a state with the same count but another wait is not the expected one', async () => {
    await store.replace('key-1', null, throttle(3, 1_000));

    await expect(store.replace('key-1', throttle(3, 2_000), throttle(4))).resolves.toBe(false);
    await expect(store.find('key-1')).resolves.toMatchObject({ failures: 3 });
  });

  it('FR-ID11: clearing forgets one key and keeps the others', async () => {
    await store.replace('key-1', null, throttle(4));
    await store.replace('key-2', null, throttle(2));

    await store.clear('key-1');

    await expect(store.find('key-1')).resolves.toBeNull();
    await expect(store.find('key-2')).resolves.toMatchObject({ failures: 2 });
    await expect(store.replace('key-1', null, throttle(1))).resolves.toBe(true);
  });
}
