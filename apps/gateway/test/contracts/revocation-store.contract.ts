import type { RevocationStore } from '../../src/application/ports';

export interface RevocationStoreHarness {
  store: () => RevocationStore;
  now: () => Date;
  /** Waits, or moves the clock, until `until` has passed. */
  passTime: (until: Date) => Promise<void>;
}

/** Run against the in-memory store and the Redis one, so the fake cannot drift from Redis. */
export function revocationStoreContract(name: string, harness: () => RevocationStoreHarness) {
  describe(`${name} (revocation store contract)`, () => {
    let subject: RevocationStoreHarness;
    const after = (ms: number) => new Date(subject.now().getTime() + ms);

    beforeEach(() => {
      subject = harness();
    });

    it('NFR-GW08: knows no revocation of a user or session it was never told about', async () => {
      await expect(subject.store().find('user-1', 'session-1')).resolves.toEqual({
        sessionRevoked: false,
        revokedBefore: null,
      });
    });

    it('NFR-GW08: denies a revoked session and only that one', async () => {
      const store = subject.store();
      await store.denySession('session-1', after(60_000));

      await expect(store.find('user-1', 'session-1')).resolves.toEqual({
        sessionRevoked: true,
        revokedBefore: null,
      });
      await expect(store.find('user-1', 'session-2')).resolves.toMatchObject({
        sessionRevoked: false,
      });
      await expect(store.find('user-1', null)).resolves.toMatchObject({ sessionRevoked: false });
    });

    it('NFR-GW08: keeps the time of a logout from all sessions to the millisecond, per user', async () => {
      const store = subject.store();
      const revokedAt = new Date('2026-12-01T12:00:00.123Z');
      await store.denyIssuedBefore('user-1', revokedAt, after(60_000));

      await expect(store.find('user-1', 'session-1')).resolves.toEqual({
        sessionRevoked: false,
        revokedBefore: revokedAt,
      });
      await expect(store.find('user-2', null)).resolves.toMatchObject({ revokedBefore: null });
    });

    it('NFR-GW08: an older or repeated logout from all sessions keeps the latest time', async () => {
      const store = subject.store();
      const latest = new Date('2026-12-01T12:00:05.000Z');
      await store.denyIssuedBefore('user-1', latest, after(60_000));
      await store.denyIssuedBefore('user-1', latest, after(60_000));
      await store.denyIssuedBefore('user-1', new Date('2026-12-01T12:00:01.000Z'), after(60_000));

      await expect(store.find('user-1', null)).resolves.toMatchObject({ revokedBefore: latest });
    });

    it('NFR-GW08: forgets a revocation once its time is up', async () => {
      const store = subject.store();
      const until = after(300);
      await store.denySession('session-1', until);
      await store.denyIssuedBefore('user-1', subject.now(), until);

      await subject.passTime(until);

      await expect(store.find('user-1', 'session-1')).resolves.toEqual({
        sessionRevoked: false,
        revokedBefore: null,
      });
    });

    it('NFR-GW08: a later expiry of the same revocation extends it, an earlier one does not shorten it', async () => {
      const store = subject.store();
      const short = after(300);
      await store.denySession('session-1', after(60_000));
      await store.denySession('session-1', short);

      await subject.passTime(short);

      await expect(store.find('user-1', 'session-1')).resolves.toMatchObject({
        sessionRevoked: true,
      });
    });
  });
}
