import { isRevoked, NO_REVOCATIONS, revocationExpiry } from './revocation';

const token = {
  userId: 'user-1',
  sessionId: 'session-1',
  issuedAt: new Date('2026-12-01T12:00:10.000Z'),
};

describe('isRevoked', () => {
  it('NFR-GW08: a token without revocations is not revoked', () => {
    expect(isRevoked(token, NO_REVOCATIONS)).toBe(false);
  });

  it('NFR-GW08: a token of a revoked session is revoked whatever its age', () => {
    expect(isRevoked(token, { sessionRevoked: true, revokedBefore: null })).toBe(true);
    expect(
      isRevoked(token, { sessionRevoked: true, revokedBefore: new Date('2026-12-01T11:00:00Z') }),
    ).toBe(true);
  });

  it.each([
    ['one second after the token', '2026-12-01T12:00:11.000Z', true],
    ['1 ms into the next second', '2026-12-01T12:00:11.001Z', true],
    ['in the same second, at its end', '2026-12-01T12:00:10.999Z', false],
    ['in the same second, at its start', '2026-12-01T12:00:10.000Z', false],
    ['before the token', '2026-12-01T12:00:09.999Z', false],
  ])('NFR-GW08: logout from all sessions %s: revoked %s', (_case, revokedBefore, expected) => {
    expect(
      isRevoked(token, { sessionRevoked: false, revokedBefore: new Date(revokedBefore) }),
    ).toBe(expected);
  });
});

describe('revocationExpiry', () => {
  it('NFR-GW08: keeps a revocation for one access token lifetime after it', () => {
    expect(revocationExpiry(new Date('2026-12-01T12:00:00.000Z'), 900_000)).toEqual(
      new Date('2026-12-01T12:15:00.000Z'),
    );
  });
});
