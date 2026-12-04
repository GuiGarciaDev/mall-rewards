import { z } from 'zod';
import { defineMessage, utcInstant, uuid } from './envelope';

export const USER_ROLES = ['CUSTOMER', 'MERCHANT', 'ADMIN'] as const;

/** FR-ID12. The CPF is what Purchases needs to match the invoice's buyer (FR-PU05). */
export const UserRegistered = defineMessage(
  'UserRegistered',
  1,
  z.object({
    userId: uuid,
    role: z.enum(USER_ROLES),
    cpf: z
      .string()
      .regex(/^\d{11}$/)
      .nullable(),
    registeredAt: utcInstant,
  }),
);

export const SESSION_REVOCATION_REASONS = [
  'LOGOUT',
  'REFRESH_TOKEN_REUSE',
  'REVOKED_BY_USER',
  'LOGOUT_ALL',
] as const;

/** FR-ID15: the access tokens carrying this `sid` must stop working (NFR-GW08). */
export const SessionRevoked = defineMessage(
  'SessionRevoked',
  1,
  z.object({
    userId: uuid,
    sessionId: uuid,
    reason: z.enum(SESSION_REVOCATION_REASONS),
    revokedAt: utcInstant,
  }),
);

/** FR-ID15: every access token of the user issued before `revokedAt` must stop working. */
export const AllSessionsRevoked = defineMessage(
  'AllSessionsRevoked',
  1,
  z.object({
    userId: uuid,
    revokedAt: utcInstant,
  }),
);
