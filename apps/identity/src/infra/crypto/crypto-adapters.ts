import { hash, verify } from '@node-rs/argon2';
import { createHash, randomBytes } from 'node:crypto';
import type { PasswordHasher, SecretGenerator, TokenHasher } from '../../application/ports';

/** OWASP minimum for argon2id: 19 MiB of memory, 2 iterations, parallelism 1. */
export const ARGON2_PARAMETERS = { memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;

export class Argon2PasswordHasher implements PasswordHasher {
  hash(password: string): Promise<string> {
    // The library's default algorithm is argon2id; its const enum cannot be referenced here.
    return hash(password, ARGON2_PARAMETERS);
  }

  async verify(passwordHash: string, password: string): Promise<boolean> {
    try {
      return await verify(passwordHash, password);
    } catch {
      return false;
    }
  }
}

/**
 * Refresh tokens carry 256 random bits, so a fast hash is enough: there is nothing to brute force,
 * unlike a password.
 */
export class Sha256TokenHasher implements TokenHasher {
  hash(token: string): string {
    return createHash('sha256').update(token).digest('base64url');
  }
}

export class RandomSecretGenerator implements SecretGenerator {
  generate(): string {
    return randomBytes(32).toString('base64url');
  }
}
