import { generateKeyPairSync } from 'node:crypto';
import { rotateSigningKeys, type RotationInput } from './key-rotation';
import { publicJwkOf, retentionMs } from './key-set';

const NOW = new Date('2026-12-01T12:00:00.000Z');
const RETENTION = retentionMs(900);

const pems = Array.from(
  { length: 4 },
  () =>
    generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    }).privateKey,
);
const [active, next, generatedA, generatedB] = pems as [string, string, string, string];

function input(overrides: Partial<RotationInput> = {}): RotationInput {
  const generated = [generatedA, generatedB];
  return {
    activePem: active,
    nextPem: next,
    retired: [],
    now: NOW,
    retentionMs: RETENTION,
    discardCurrent: false,
    generatePem: () => generated.shift() as string,
    ...overrides,
  };
}

describe('rotateSigningKeys', () => {
  it('NFR-ID06: the next key becomes active, a new next key is made, and the old active key retires now', () => {
    expect(rotateSigningKeys(input())).toEqual({
      activePem: next,
      nextPem: generatedA,
      retired: [{ jwk: publicJwkOf(active), retiredAt: NOW }],
    });
  });

  it('NFR-ID06: without a next key, a new one becomes active at once', () => {
    expect(rotateSigningKeys(input({ nextPem: null }))).toMatchObject({
      activePem: generatedA,
      nextPem: generatedB,
    });
  });

  it('NFR-ID06: drops retired keys whose retention has ended and keeps the one 1 ms short of it', () => {
    const ended = { jwk: publicJwkOf(generatedA), retiredAt: new Date(NOW.getTime() - RETENTION) };
    const kept = {
      jwk: publicJwkOf(generatedB),
      retiredAt: new Date(NOW.getTime() - RETENTION + 1),
    };

    const rotated = rotateSigningKeys(input({ retired: [ended, kept] }));

    expect(rotated.retired).toEqual([kept, { jwk: publicJwkOf(active), retiredAt: NOW }]);
  });

  it('NFR-ID06: after a compromise, discards every key: new active and next keys and nothing retired', () => {
    const retired = [{ jwk: publicJwkOf(generatedB), retiredAt: NOW }];

    expect(rotateSigningKeys(input({ discardCurrent: true, retired }))).toEqual({
      activePem: generatedA,
      nextPem: generatedB,
      retired: [],
    });
  });
});
