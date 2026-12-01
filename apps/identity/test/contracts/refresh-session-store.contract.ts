import type { RefreshSessionStore } from '../../src/application/ports';
import { RefreshSession } from '../../src/domain/refresh-session';

const NOW = new Date('2026-12-01T12:00:00.000Z');
const TTL = 7 * 24 * 60 * 60 * 1000;

export function session(familyId: string, userId: string, tokenHash = `hash-${familyId}`) {
  return RefreshSession.start({ familyId, userId, tokenHash, now: NOW, ttlMs: TTL });
}

/** Shared by the in-memory fake and the Redis store. */
export function refreshSessionStoreContract(create: () => Promise<RefreshSessionStore>): void {
  let store: RefreshSessionStore;

  beforeEach(async () => {
    store = await create();
  });

  it('creates a session and finds it by family', async () => {
    const created = session('family-1', 'user-1');
    await store.create(created);

    const found = await store.find('family-1');

    expect(found?.toProps()).toEqual(created.toProps());
  });

  it('returns null for an unknown family', async () => {
    await expect(store.find('missing')).resolves.toBeNull();
  });

  it('FR-ID04: replaces the session when the stored token is the expected one', async () => {
    const current = session('family-1', 'user-1', 'hash-a');
    await store.create(current);
    const next = current.rotate('hash-b', NOW, TTL);

    await expect(store.replace(current, next)).resolves.toBe(true);

    await expect(store.find('family-1')).resolves.toMatchObject({ tokenHash: 'hash-b' });
  });

  it('FR-ID05: refuses to replace from a token that is no longer current', async () => {
    const original = session('family-1', 'user-1', 'hash-a');
    await store.create(original);
    await store.replace(original, original.rotate('hash-b', NOW, TTL));

    await expect(store.replace(original, original.rotate('hash-c', NOW, TTL))).resolves.toBe(false);
    await expect(store.find('family-1')).resolves.toMatchObject({ tokenHash: 'hash-b' });
  });

  it('refuses to replace a revoked session', async () => {
    const original = session('family-1', 'user-1', 'hash-a');
    await store.create(original);
    await store.revoke('family-1');

    await expect(store.replace(original, original.rotate('hash-b', NOW, TTL))).resolves.toBe(false);
    await expect(store.find('family-1')).resolves.toBeNull();
  });

  it('FR-ID06: revokes a single family and keeps the others', async () => {
    await store.create(session('family-1', 'user-1'));
    await store.create(session('family-2', 'user-1'));

    await store.revoke('family-1');

    await expect(store.find('family-1')).resolves.toBeNull();
    await expect(store.find('family-2')).resolves.not.toBeNull();
  });

  it('FR-ID06: revokes every family of a user and only of that user', async () => {
    await store.create(session('family-1', 'user-1'));
    await store.create(session('family-2', 'user-1'));
    await store.create(session('family-3', 'user-2'));

    await store.revokeAllForUser('user-1');

    await expect(store.find('family-1')).resolves.toBeNull();
    await expect(store.find('family-2')).resolves.toBeNull();
    await expect(store.find('family-3')).resolves.not.toBeNull();
  });

  it('revoking something that does not exist is a no-op', async () => {
    await expect(store.revoke('missing')).resolves.toBeUndefined();
    await expect(store.revokeAllForUser('nobody')).resolves.toBeUndefined();
  });
}
