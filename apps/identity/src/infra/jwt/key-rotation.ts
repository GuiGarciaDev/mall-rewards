import { publicJwkOf, type RetiredPublicKey } from './key-set';

export interface SigningKeyMaterial {
  activePem: string;
  nextPem: string;
  retired: readonly RetiredPublicKey[];
}

export interface RotationInput extends Omit<SigningKeyMaterial, 'nextPem'> {
  nextPem: string | null;
  now: Date;
  retentionMs: number;
  generatePem: () => string;
  /**
   * After a compromise: every key in the same place as the compromised one is discarded, so the
   * new active key was never published and tokens signed by the old keys stop verifying.
   */
  discardCurrent: boolean;
}

export function rotateSigningKeys(input: RotationInput): SigningKeyMaterial {
  if (input.discardCurrent) {
    return { activePem: input.generatePem(), nextPem: input.generatePem(), retired: [] };
  }
  const stillNeeded = input.retired.filter(
    ({ retiredAt }) => input.now.getTime() < retiredAt.getTime() + input.retentionMs,
  );
  return {
    activePem: input.nextPem ?? input.generatePem(),
    nextPem: input.generatePem(),
    retired: [...stillNeeded, { jwk: publicJwkOf(input.activePem), retiredAt: input.now }],
  };
}
