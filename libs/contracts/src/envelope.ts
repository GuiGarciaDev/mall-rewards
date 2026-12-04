import { z } from 'zod';

/** The topic exchange every integration event is published to, routed by its `eventType`. */
export const EVENTS_EXCHANGE = 'mall.events';

export const uuid = z.uuid();
/** UTC instant in ISO-8601 with the `Z` designator (NFR-G05). */
export const utcInstant = z.iso.datetime();

export interface MessageContract<
  Type extends string = string,
  Version extends number = number,
  Payload extends z.ZodType = z.ZodType,
> {
  readonly type: Type;
  readonly version: Version;
  readonly payload: Payload;
  readonly envelope: z.ZodType<Envelope<Type, Version, z.output<Payload>>>;
}

export interface Envelope<
  Type extends string = string,
  Version extends number = number,
  Payload = unknown,
> {
  eventId: string;
  eventType: Type;
  eventVersion: Version;
  occurredAt: string;
  correlationId: string;
  payload: Payload;
}

export type PayloadOf<Contract extends MessageContract> = z.output<Contract['payload']>;
export type EnvelopeOf<Contract extends MessageContract> = Envelope<
  Contract['type'],
  Contract['version'],
  PayloadOf<Contract>
>;

/**
 * Declares a message: its type, its version and the schema of its payload (NFR-G03). A breaking
 * change to a payload is a new version; consumers ignore fields they do not know, so adding an
 * optional one is not.
 */
export function defineMessage<
  const Type extends string,
  const Version extends number,
  Payload extends z.ZodType,
>(type: Type, version: Version, payload: Payload): MessageContract<Type, Version, Payload> {
  const envelope = z.strictObject({
    eventId: uuid,
    eventType: z.literal(type),
    eventVersion: z.literal(version),
    occurredAt: utcInstant,
    correlationId: z.string().min(1).max(128),
    payload,
  }) as unknown as z.ZodType<Envelope<Type, Version, z.output<Payload>>>;
  return { type, version, payload, envelope };
}

export interface EnvelopeMetadata {
  eventId: string;
  occurredAt: Date;
  correlationId: string;
}

/** Wraps a payload in its envelope, validated against the contract: an invalid one throws. */
export function createEnvelope<Contract extends MessageContract>(
  contract: Contract,
  payload: PayloadOf<Contract>,
  metadata: EnvelopeMetadata,
): EnvelopeOf<Contract> {
  return contract.envelope.parse({
    eventId: metadata.eventId,
    eventType: contract.type,
    eventVersion: contract.version,
    occurredAt: metadata.occurredAt.toISOString(),
    correlationId: metadata.correlationId,
    payload,
  }) as EnvelopeOf<Contract>;
}

/** A message to publish, before the outbox gives it an id, a time and a correlation id. */
export interface Outgoing<Contract extends MessageContract = MessageContract> {
  contract: Contract;
  payload: PayloadOf<Contract>;
}

export function outgoing<Contract extends MessageContract>(
  contract: Contract,
  payload: PayloadOf<Contract>,
): Outgoing<Contract> {
  return { contract, payload };
}
