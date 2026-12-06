import {
  AllSessionsRevoked,
  contractOf,
  createEnvelope,
  DebitRequested,
  MESSAGE_CONTRACTS,
  type MessageContract,
  PointsDebited,
  PointsDebitRejected,
  PurchaseApproved,
  PurchaseRejected,
  RedemptionCancelled,
  SessionRevoked,
  StoreRegistered,
  StoreUpdated,
  UserRegistered,
  ValidatePurchase,
} from './index';

const USER_ID = '3f1c8a52-6a0e-4d55-9d0b-2b1f7c2a9e11';
const OTHER_ID = '9b2d4e61-0c7f-4a8e-8f3a-5d6c7b8a9f10';
const metadata = {
  eventId: 'a7c1e2d3-4b5f-4c6d-8e7f-901234567890',
  occurredAt: new Date('2026-12-03T12:00:00.000Z'),
  correlationId: 'corr-1',
};

const validPayloads: Record<string, unknown> = {
  UserRegistered: {
    userId: USER_ID,
    role: 'CUSTOMER',
    cpf: '52998224725',
    registeredAt: '2026-12-03T12:00:00.000Z',
  },
  SessionRevoked: {
    userId: USER_ID,
    sessionId: OTHER_ID,
    reason: 'LOGOUT',
    revokedAt: '2026-12-03T12:00:00.000Z',
  },
  AllSessionsRevoked: { userId: USER_ID, revokedAt: '2026-12-03T12:00:00.000Z' },
  StoreRegistered: {
    storeId: USER_ID,
    name: 'Livraria Central',
    cnpj: '11222333000181',
    category: 'BOOKS',
    active: true,
    revision: 1,
    occurredAt: '2026-12-03T12:00:00.000Z',
  },
  StoreUpdated: {
    storeId: USER_ID,
    name: 'Livraria Central',
    cnpj: '11222333000181',
    category: 'BOOKS',
    active: false,
    revision: 2,
    occurredAt: '2026-12-03T12:00:00.000Z',
  },
  PurchaseApproved: {
    purchaseId: USER_ID,
    customerId: OTHER_ID,
    storeId: USER_ID,
    category: 'BOOKS',
    amountCents: 12_345,
    approvedAt: '2026-12-03T12:00:00.000Z',
  },
  PurchaseRejected: {
    purchaseId: USER_ID,
    customerId: OTHER_ID,
    reason: 'CPF_MISMATCH',
    rejectedAt: '2026-12-03T12:00:00.000Z',
  },
  ValidatePurchase: { purchaseId: USER_ID },
  DebitRequested: {
    redemptionId: USER_ID,
    customerId: OTHER_ID,
    points: 500,
    requestedAt: '2026-12-03T12:00:00.000Z',
  },
  RedemptionCancelled: {
    redemptionId: USER_ID,
    customerId: OTHER_ID,
    cancelledAt: '2026-12-03T12:00:00.000Z',
  },
  PointsDebited: {
    redemptionId: USER_ID,
    customerId: OTHER_ID,
    points: 500,
    entryId: USER_ID,
    debitedAt: '2026-12-03T12:00:00.000Z',
  },
  PointsDebitRejected: {
    redemptionId: USER_ID,
    customerId: OTHER_ID,
    reason: 'INSUFFICIENT_BALANCE',
    rejectedAt: '2026-12-03T12:00:00.000Z',
  },
};

function envelopeOf(contract: MessageContract, payload: unknown = validPayloads[contract.type]) {
  return {
    eventId: metadata.eventId,
    eventType: contract.type,
    eventVersion: contract.version,
    occurredAt: '2026-12-03T12:00:00.000Z',
    correlationId: 'corr-1',
    payload,
  };
}

describe('message contracts', () => {
  it('NFR-G03: declares every message once, each with a version', () => {
    const types = MESSAGE_CONTRACTS.map((contract) => contract.type);

    expect(new Set(types).size).toBe(types.length);
    expect(types.sort()).toEqual(Object.keys(validPayloads).sort());
    expect(MESSAGE_CONTRACTS.every((contract) => contract.version === 1)).toBe(true);
  });

  it.each(MESSAGE_CONTRACTS.map((contract) => [contract.type, contract] as const))(
    'NFR-G03: %s accepts a valid envelope',
    (_type, contract) => {
      expect(contract.envelope.parse(envelopeOf(contract))).toEqual(envelopeOf(contract));
    },
  );

  it.each([
    ['eventId', { eventId: 'not-a-uuid' }],
    ['eventType', { eventType: 'SomethingElse' }],
    ['eventVersion', { eventVersion: 2 }],
    ['occurredAt with an offset', { occurredAt: '2026-12-03T09:00:00.000-03:00' }],
    ['occurredAt that is not a date', { occurredAt: 'yesterday' }],
    ['an empty correlationId', { correlationId: '' }],
    ['an unknown envelope field', { extra: true }],
  ])('NFR-G03: rejects an envelope with %s', (_case, change) => {
    expect(
      UserRegistered.envelope.safeParse({ ...envelopeOf(UserRegistered), ...change }).success,
    ).toBe(false);
  });

  it.each(['eventId', 'eventType', 'eventVersion', 'occurredAt', 'correlationId', 'payload'])(
    'NFR-G03: rejects an envelope without %s',
    (field) => {
      const envelope = Object.fromEntries(
        Object.entries(envelopeOf(UserRegistered)).filter(([name]) => name !== field),
      );

      expect(UserRegistered.envelope.safeParse(envelope).success).toBe(false);
    },
  );

  it('NFR-G03: ignores payload fields it does not know, so adding an optional one is not breaking', () => {
    const parsed = UserRegistered.envelope.parse(
      envelopeOf(UserRegistered, {
        ...(validPayloads['UserRegistered'] as object),
        nickname: 'Ana',
      }),
    );

    expect(parsed.payload).toEqual(validPayloads['UserRegistered']);
  });

  it.each([
    [UserRegistered, { cpf: '529.982.247-25' }],
    [UserRegistered, { role: 'GUEST' }],
    [SessionRevoked, { sessionId: 'abc' }],
    [SessionRevoked, { reason: 'BORED' }],
    [AllSessionsRevoked, { revokedAt: '2026-12-03' }],
    [StoreRegistered, { cnpj: '11.222.333/0001-81' }],
    [StoreRegistered, { cnpj: '911222333000181' }],
    [StoreRegistered, { cnpj: '112223330001819' }],
    [StoreRegistered, { revision: 0 }],
    [StoreUpdated, { name: '' }],
    [PurchaseApproved, { amountCents: 10.5 }],
    [PurchaseApproved, { amountCents: -1 }],
    [PurchaseRejected, { reason: '' }],
    [ValidatePurchase, { purchaseId: 42 }],
    [DebitRequested, { points: 0 }],
    [DebitRequested, { points: 1.5 }],
    [RedemptionCancelled, { redemptionId: 'abc' }],
    [PointsDebited, { points: -5 }],
    [PointsDebitRejected, { reason: 'BORED' }],
  ] as const)('NFR-G03: %s rejects the payload change %j', (contract, change) => {
    const payload = { ...(validPayloads[contract.type] as object), ...change };

    expect(contract.envelope.safeParse(envelopeOf(contract, payload)).success).toBe(false);
  });

  it('accepts a user without a CPF, as the seeded admin is', () => {
    const payload = { ...(validPayloads['UserRegistered'] as object), cpf: null, role: 'ADMIN' };

    expect(UserRegistered.envelope.safeParse(envelopeOf(UserRegistered, payload)).success).toBe(
      true,
    );
  });

  it('createEnvelope wraps a payload with its type, version and UTC time', () => {
    const envelope = createEnvelope(ValidatePurchase, { purchaseId: USER_ID }, metadata);

    expect(envelope).toEqual({
      eventId: metadata.eventId,
      eventType: 'ValidatePurchase',
      eventVersion: 1,
      occurredAt: '2026-12-03T12:00:00.000Z',
      correlationId: 'corr-1',
      payload: { purchaseId: USER_ID },
    });
  });

  it('createEnvelope refuses a payload outside the contract', () => {
    expect(() => createEnvelope(ValidatePurchase, { purchaseId: 'nope' }, metadata)).toThrow();
  });

  it('finds a contract by its type, and nothing for an unknown one', () => {
    expect(contractOf('PurchaseApproved')).toBe(PurchaseApproved);
    expect(contractOf('PurchaseCancelled')).toBeUndefined();
  });
});
