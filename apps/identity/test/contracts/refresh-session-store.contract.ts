import type { RefreshSessionStore } from '../../src/application/ports';
import { RefreshSession, type SessionLifetime } from '../../src/domain/refresh-session';

// The Redis implementation expires keys at these times, so they must be in the future.
const NOW = new Date();
const DAY = 24 * 60 * 60 * 1000;
export const LIFETIME: SessionLifetime = { refreshTokenTtlMs: 7 * DAY, maxLifetimeMs: 30 * DAY };

export function session(
  familyId: string,
  userId: string,
  tokenHash = `hash-${familyId}`,
  userAgent: string | null = `agent-${familyId}`,
) {
  return RefreshSession.start({
    familyId,
    sessionId: `session-of-${familyId}`,
    userId,
    tokenHash,
    userAgent,
    now: NOW,
    lifetime: LIFETIME,
  });
}

const sorted = (sessions: RefreshSession[]) =>
  sessions.map((found) => found.toProps()).sort((a, b) => a.familyId.localeCompare(b.familyId));

/** Shared by the in-memory fake and the Redis store. */
export function refreshSessionStoreContract(create: () => Promise<RefreshSessionStore>): void {
  let store: RefreshSessionStore;

  beforeEach(async () => {
    store = await create();
  });

  it('FR-ID14: creates a session and finds it by family, with every field', async () => {
    const created = session('family-1', 'user-1');
    await store.create(created);

    const found = await store.find('family-1');

    expect(found?.toProps()).toEqual(created.toProps());
  });

  it('FR-ID14: keeps a session without a user agent', async () => {
    const created = session('family-1', 'user-1', 'hash-1', null);
    await store.create(created);

    await expect(store.find('family-1')).resolves.toMatchObject({ userAgent: null });
  });

  it('FR-ID14: lists every session of a user and only of that user', async () => {
    const first = session('family-1', 'user-1');
    const second = session('family-2', 'user-1');
    await store.create(first);
    await store.create(second);
    await store.create(session('family-3', 'user-2'));

    expect(sorted(await store.listForUser('user-1'))).toEqual(sorted([first, second]));
    await expect(store.listForUser('nobody')).resolves.toEqual([]);
  });

  it('FR-ID14: a rotation updates the last use and the list shows it', async () => {
    const original = session('family-1', 'user-1', 'hash-a');
    await store.create(original);
    const rotated = original.rotate('hash-b', new Date(NOW.getTime() + DAY), LIFETIME);

    await store.replace(original, rotated);

    expect(sorted(await store.listForUser('user-1'))).toEqual(sorted([rotated]));
  });

  it('FR-ID14: a revoked session leaves the list', async () => {
    await store.create(session('family-1', 'user-1'));
    await store.create(session('family-2', 'user-1'));

    await store.revoke('family-1');

    expect((await store.listForUser('user-1')).map((found) => found.familyId)).toEqual([
      'family-2',
    ]);
  });

  it('returns null for an unknown family', async () => {
    await expect(store.find('missing')).resolves.toBeNull();
  });

  it('FR-ID04: replaces the session when the stored token is the expected one', async () => {
    const current = session('family-1', 'user-1', 'hash-a');
    await store.create(current);
    const next = current.rotate('hash-b', NOW, LIFETIME);

    await expect(store.replace(current, next)).resolves.toBe(true);

    await expect(store.find('family-1')).resolves.toMatchObject({ tokenHash: 'hash-b' });
  });

  it('FR-ID05: refuses to replace from a token that is no longer current', async () => {
    const original = session('family-1', 'user-1', 'hash-a');
    await store.create(original);
    await store.replace(original, original.rotate('hash-b', NOW, LIFETIME));

    await expect(store.replace(original, original.rotate('hash-c', NOW, LIFETIME))).resolves.toBe(
      false,
    );
    await expect(store.find('family-1')).resolves.toMatchObject({ tokenHash: 'hash-b' });
  });

  it('refuses to replace a revoked session', async () => {
    const original = session('family-1', 'user-1', 'hash-a');
    await store.create(original);
    await store.revoke('family-1');

    await expect(store.replace(original, original.rotate('hash-b', NOW, LIFETIME))).resolves.toBe(
      false,
    );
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

  it('NFR-ID06: revokes every session of every user, counting them', async () => {
    await store.create(session('family-1', 'user-1'));
    await store.create(session('family-2', 'user-1'));
    await store.create(session('family-3', 'user-2'));

    await expect(store.revokeEverySession()).resolves.toBe(3);

    await expect(store.find('family-1')).resolves.toBeNull();
    await expect(store.find('family-3')).resolves.toBeNull();
    await expect(store.listForUser('user-1')).resolves.toEqual([]);
    await expect(store.revokeEverySession()).resolves.toBe(0);
  });

  it('revoking something that does not exist is a no-op', async () => {
    await expect(store.revoke('missing')).resolves.toBeUndefined();
    await expect(store.revokeAllForUser('nobody')).resolves.toBeUndefined();
  });
}
