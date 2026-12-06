import { FixedClock } from '@mall/testing';
import { InMemoryRevocationStore } from '../../test/fakes';
import { RecordRevocation } from './record-revocation';

const NOW = new Date('2026-12-01T12:00:00.000Z');
const TTL_MS = 15 * 60_000;
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs);

function setup() {
  const clock = new FixedClock(NOW);
  const store = new InMemoryRevocationStore(clock);
  return { clock, store, record: new RecordRevocation(store, clock, TTL_MS) };
}

describe('RecordRevocation', () => {
  it('NFR-GW08: denies a revoked session for one token lifetime after the revocation', async () => {
    const { clock, store, record } = setup();

    await record.sessionRevoked({ sessionId: 'session-1', revokedAt: at(-60_000) });

    expect((await store.find('user-1', 'session-1')).sessionRevoked).toBe(true);
    clock.set(at(TTL_MS - 60_001));
    expect((await store.find('user-1', 'session-1')).sessionRevoked).toBe(true);
    clock.set(at(TTL_MS - 60_000));
    expect((await store.find('user-1', 'session-1')).sessionRevoked).toBe(false);
  });

  it('NFR-GW08: ignores a revocation older than a token lifetime, which no valid token can match', async () => {
    const { store, record } = setup();

    await record.sessionRevoked({ sessionId: 'session-1', revokedAt: at(-TTL_MS) });
    await record.allSessionsRevoked({ userId: 'user-1', revokedAt: at(-TTL_MS) });

    expect(await store.find('user-1', 'session-1')).toEqual({
      sessionRevoked: false,
      revokedBefore: null,
    });
  });

  it('NFR-GW08: records the time of a logout from all sessions', async () => {
    const { store, record } = setup();

    await record.allSessionsRevoked({ userId: 'user-1', revokedAt: at(-1_000) });

    expect((await store.find('user-1', null)).revokedBefore).toEqual(at(-1_000));
  });

  it('NFR-GW08: a duplicated or out-of-order logout from all sessions keeps the latest time', async () => {
    const { store, record } = setup();

    await record.allSessionsRevoked({ userId: 'user-1', revokedAt: at(-1_000) });
    await record.allSessionsRevoked({ userId: 'user-1', revokedAt: at(-5_000) });
    await record.allSessionsRevoked({ userId: 'user-1', revokedAt: at(-1_000) });

    expect((await store.find('user-1', null)).revokedBefore).toEqual(at(-1_000));
  });

  it('NFR-GW08: a duplicated session revocation changes nothing', async () => {
    const { store, record } = setup();

    await record.sessionRevoked({ sessionId: 'session-1', revokedAt: at(0) });
    await record.sessionRevoked({ sessionId: 'session-1', revokedAt: at(0) });

    expect(await store.find('user-1', 'session-1')).toEqual({
      sessionRevoked: true,
      revokedBefore: null,
    });
  });
});
