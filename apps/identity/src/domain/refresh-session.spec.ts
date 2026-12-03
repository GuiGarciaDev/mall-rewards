import { RefreshSession, type SessionLifetime, USER_AGENT_MAX_LENGTH } from './refresh-session';

const NOW = new Date('2026-12-01T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const LIFETIME: SessionLifetime = { refreshTokenTtlMs: 7 * DAY, maxLifetimeMs: 30 * DAY };

function start(userAgent: string | null = 'Mozilla/5.0'): RefreshSession {
  return RefreshSession.start({
    familyId: 'family-1',
    sessionId: 'session-1',
    userId: 'user-1',
    tokenHash: 'hash-1',
    userAgent,
    now: NOW,
    lifetime: LIFETIME,
  });
}

function at(offsetMs: number): Date {
  return new Date(NOW.getTime() + offsetMs);
}

/** Refreshes every `everyMs` until `untilMs` after the start, as an active client would. */
function keptAlive(everyMs: number, untilMs: number): RefreshSession {
  let session = start();
  for (let elapsed = everyMs; elapsed <= untilMs; elapsed += everyMs) {
    session = session.rotate(`hash-${String(elapsed)}`, at(elapsed), LIFETIME);
  }
  return session;
}

describe('RefreshSession', () => {
  it('FR-ID03 FR-ID14: starts a family whose refresh token lasts 7 days, recording when and from where', () => {
    expect(start().toProps()).toEqual({
      familyId: 'family-1',
      sessionId: 'session-1',
      userId: 'user-1',
      tokenHash: 'hash-1',
      userAgent: 'Mozilla/5.0',
      startedAt: NOW,
      lastUsedAt: NOW,
      expiresAt: new Date('2026-12-08T12:00:00.000Z'),
    });
  });

  it('FR-ID03: the current token is valid until 1 ms before expiring', () => {
    expect(start().statusOf('hash-1', at(7 * DAY - 1))).toBe('current');
  });

  it('FR-ID03: the current token expires at exactly 7 days', () => {
    expect(start().statusOf('hash-1', at(7 * DAY))).toBe('expired');
  });

  it('FR-ID04 FR-ID14: rotation keeps the family and the start, replaces the token and renews the expiry', () => {
    const later = new Date('2026-12-03T00:00:00.000Z');

    const rotated = start().rotate('hash-2', later, LIFETIME);

    expect(rotated.toProps()).toEqual({
      familyId: 'family-1',
      sessionId: 'session-1',
      userId: 'user-1',
      tokenHash: 'hash-2',
      userAgent: 'Mozilla/5.0',
      startedAt: NOW,
      lastUsedAt: later,
      expiresAt: new Date('2026-12-10T00:00:00.000Z'),
    });
    expect(rotated.statusOf('hash-2', later)).toBe('current');
  });

  it('NFR-ID07: a rotation near the end gives the refresh token only the time left in the session', () => {
    const rotated = start().rotate('hash-2', at(25 * DAY), LIFETIME);

    expect(rotated.expiresAt).toEqual(at(30 * DAY));
  });

  it('NFR-ID07: a rotation exactly 7 days before the end still gets the full 7 days', () => {
    const rotated = start().rotate('hash-2', at(23 * DAY), LIFETIME);

    expect(rotated.expiresAt).toEqual(at(30 * DAY));
  });

  it('NFR-ID07: a session kept alive daily is still usable 1 ms before 30 days', () => {
    const session = keptAlive(DAY, 29 * DAY);

    expect(session.statusOf(session.tokenHash, at(30 * DAY - 1))).toBe('current');
  });

  it('NFR-ID07: a session kept alive daily ends at exactly 30 days, however recent the last refresh', () => {
    const session = keptAlive(DAY, 29 * DAY);

    expect(session.statusOf(session.tokenHash, at(30 * DAY))).toBe('expired');
  });

  it('NFR-ID07: a lifetime shorter than the token TTL caps the first token too', () => {
    const session = RefreshSession.start({
      familyId: 'family-1',
      sessionId: 'session-1',
      userId: 'user-1',
      tokenHash: 'hash-1',
      userAgent: null,
      now: NOW,
      lifetime: { refreshTokenTtlMs: 7 * DAY, maxLifetimeMs: DAY },
    });

    expect(session.expiresAt).toEqual(at(DAY));
  });

  it('FR-ID05: a token replaced by rotation counts as reused', () => {
    const rotated = start().rotate('hash-2', NOW, LIFETIME);

    expect(rotated.statusOf('hash-1', NOW)).toBe('reused');
  });

  it('FR-ID05: a mismatching token counts as reused even after expiry', () => {
    expect(start().statusOf('other', at(7 * DAY))).toBe('reused');
  });

  it('FR-ID14: keeps the user agent printable and at most 256 characters', () => {
    const long = 'a'.repeat(USER_AGENT_MAX_LENGTH + 1);

    expect(start(' Agent\u0000/1\n ').userAgent).toBe('Agent/1');
    expect(start(long).userAgent).toBe('a'.repeat(USER_AGENT_MAX_LENGTH));
    expect(start('a'.repeat(USER_AGENT_MAX_LENGTH)).userAgent).toHaveLength(USER_AGENT_MAX_LENGTH);
  });

  it('FR-ID14: records no user agent when none or only blanks were sent', () => {
    expect(start(null).userAgent).toBeNull();
    expect(start(' \t ').userAgent).toBeNull();
  });

  it('restores from props without sharing them', () => {
    const props = start().toProps();
    const restored = RefreshSession.restore(props);
    props.tokenHash = 'changed';

    expect(restored.tokenHash).toBe('hash-1');
    expect(restored.familyId).toBe('family-1');
    expect(restored.sessionId).toBe('session-1');
    expect(restored.userId).toBe('user-1');
    expect(restored.startedAt).toEqual(NOW);
    expect(restored.lastUsedAt).toEqual(NOW);
    expect(restored.expiresAt).toEqual(new Date('2026-12-08T12:00:00.000Z'));
  });
});
