import { RefreshSession } from './refresh-session';

const NOW = new Date('2026-12-01T12:00:00.000Z');
const SEVEN_DAYS = 7 * 24 * 60 * 60 * 1000;

function start(): RefreshSession {
  return RefreshSession.start({
    familyId: 'family-1',
    userId: 'user-1',
    tokenHash: 'hash-1',
    now: NOW,
    ttlMs: SEVEN_DAYS,
  });
}

describe('RefreshSession', () => {
  it('FR-ID03: starts a family whose refresh token lasts 7 days', () => {
    expect(start().toProps()).toEqual({
      familyId: 'family-1',
      userId: 'user-1',
      tokenHash: 'hash-1',
      expiresAt: new Date('2026-12-08T12:00:00.000Z'),
    });
  });

  it('FR-ID03: the current token is valid until 1 ms before expiring', () => {
    expect(start().statusOf('hash-1', new Date(NOW.getTime() + SEVEN_DAYS - 1))).toBe('current');
  });

  it('FR-ID03: the current token expires at exactly 7 days', () => {
    expect(start().statusOf('hash-1', new Date(NOW.getTime() + SEVEN_DAYS))).toBe('expired');
  });

  it('FR-ID04: rotation keeps the family, replaces the token and renews the expiry', () => {
    const later = new Date('2026-12-03T00:00:00.000Z');

    const rotated = start().rotate('hash-2', later, SEVEN_DAYS);

    expect(rotated.toProps()).toEqual({
      familyId: 'family-1',
      userId: 'user-1',
      tokenHash: 'hash-2',
      expiresAt: new Date('2026-12-10T00:00:00.000Z'),
    });
    expect(rotated.statusOf('hash-2', later)).toBe('current');
  });

  it('FR-ID05: a token replaced by rotation counts as reused', () => {
    const rotated = start().rotate('hash-2', NOW, SEVEN_DAYS);

    expect(rotated.statusOf('hash-1', NOW)).toBe('reused');
  });

  it('FR-ID05: a mismatching token counts as reused even after expiry', () => {
    expect(start().statusOf('other', new Date(NOW.getTime() + SEVEN_DAYS))).toBe('reused');
  });

  it('restores from props without sharing them', () => {
    const props = start().toProps();
    const restored = RefreshSession.restore(props);
    props.tokenHash = 'changed';

    expect(restored.tokenHash).toBe('hash-1');
    expect(restored.familyId).toBe('family-1');
    expect(restored.userId).toBe('user-1');
    expect(restored.expiresAt).toEqual(new Date('2026-12-08T12:00:00.000Z'));
  });
});
