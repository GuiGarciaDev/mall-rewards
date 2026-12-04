# ADR 0015 — Messaging: contracts, transactional outbox, inbox and retries

- **Status:** accepted
- **Date:** 2026-12-03

## Context

Phase 4 is the first phase where services talk through RabbitMQ:

- Identity tells Purchases and the gateway about users and sessions.
- Purchases validates invoices through its own queue and announces stores and decisions.

The requirements ask for:

- contracts in one place (NFR-G03);
- at-least-once delivery with idempotent consumers (NFR-G07);
- immediate retries followed by a per-consumer policy (NFR-G08);
- events written in the same transaction as the state change (NFR-G09).

## Decision

### Contracts (`libs/contracts`)

Every message is an envelope with these fields:

- `eventId`, `eventType`, `eventVersion`;
- `occurredAt`, `correlationId`;
- `payload`.

Each message type is a `defineMessage(type, version, zodSchema)`. Producers build envelopes through the contract, so nothing outside the schema is ever written. Consumers parse with the same schema, and a message that fails it goes straight to the DLQ (`INVALID_MESSAGE: …`), without retries and without stopping the consumer. The library holds schemas only, no business rules.

### Topology

**Events.** They go to one durable topic exchange, `mall.events`, with the event type as routing key. Each consumer owns a queue bound to the types it reads, and its topology is declared in code at every connection (every declaration is idempotent).

**Commands.** `ValidatePurchase` travels the same way. Purchases is its only consumer.

**Queues next to each consumer queue `<q>`.** Each one is optional:

- `<q>.dlq` — where the consumer gives up. The reason is in the `x-dead-letter-reason` header.
- `<q>.delay` — delays the **application** schedules. Purchases uses it for the SEFAZ retries of FR-PU08 and FR-PU08b.
- `<q>.retry` — the **consumer's own** delayed retries, after the immediate ones failed.

Both waiting queues have no consumer. Each message carries its own expiration, and once it expires, RabbitMQ dead-letters it back to `<q>` through the default exchange. Since the time is per message, changing a setting never conflicts with the arguments of an existing queue.

**Why two waiting queues.** RabbitMQ only expires the message at the **head** of a queue. A 5-second consumer retry queued behind a 15-minute SEFAZ retry would wait the 15 minutes. The E2E run found this: a customer who submitted right after registering waited for the SEFAZ interval. Splitting the queues keeps each one to a single delay, so the head is always the next to expire.

The delayed-message-exchange plugin was not used, to keep the image the stock `rabbitmq:management`.

### Transactional outbox and relay

**Writing.** Each service with a Postgres database has an `outbox_messages` table. The use case writes its events through a port, and the Prisma adapter inserts them in the same transaction as the state change (NFR-G09). A test forces a failure after both inserts and finds neither.

**Relaying.** The relay runs every `OUTBOX_RELAY_INTERVAL_MS` (default 1 s, NFR-PU05). Each pass:

- takes a batch of pending rows in `sequence` order with `FOR UPDATE SKIP LOCKED`, so several instances never publish the same row at once;
- publishes them on a **confirm channel**;
- marks a row published only after the broker confirms it.

A broker that is down or does not confirm leaves the rows pending for the next pass.

**What a row carries.** Its exchange, routing key, headers and an optional expiration. That lets Purchases schedule a SEFAZ retry (`<q>.delay` with an expiration) or a dead-letter (`<q>.dlq` with the reason) in the same transaction as the purchase's new status.

**Identity's sessions live in Redis**, and no transaction spans Redis and Postgres. The use cases write the event before the revocation. If the revocation then fails, an event exists for a session that still exists, which only denies its access tokens early. The other order could leave a revoked session whose tokens keep working.

### Inbox and idempotency

A consumer whose effect is not idempotent by nature claims `(consumer, messageId)` in `processed_messages`, inside the transaction of its effect. A redelivered message:

- finds its claim and is acked without running again;
- of two simultaneous deliveries, exactly one claims.

Consumers whose effect is already idempotent skip the inbox:

- recording a customer is an insert that ignores duplicates;
- the gateway's denylist keeps the latest time.

### Retries (NFR-G08)

**Immediate.** A handler failure is retried within the same delivery: 3 attempts in all, with exponential backoff and equal jitter (half of each step fixed, half random).

**After the immediate retries.** The consumer's policy decides:

- `dead-letter`: the message goes to the DLQ;
- `delay`: the message goes to `<q>.retry` with `x-delay-count` incremented, and to the DLQ once `maxDelays` is reached.

The copy is published with confirms before the original is acked. A crash between the two delivers the message again rather than losing it.

**Delays per consumer:**

| Consumer                      | Retry delay | Given up after                                                            |
| ----------------------------- | ----------- | ------------------------------------------------------------------------- |
| `gateway.session-revocations` | 5 s         | one access token lifetime, when no token it could deny is still valid     |
| `purchases.validation`        | 5 s         | the validation window (48 h)                                              |
| `purchases.customers`         | 5 s         | the validation window, since no purchase of that customer can wait longer |

**Why 5 s and not the SEFAZ interval.** The usual failure of the validation worker is a customer whose `UserRegistered` has not reached Purchases yet. That takes about one relay interval, so the retry must be short. The SEFAZ interval (15 min) is for SEFAZ outages only, and is scheduled by the application through `<q>.delay`.

### Broker in readiness

The broker check is **non-critical** in every service: `/health/ready` reports it as `degraded` without failing.

- Without the broker, Identity and Purchases still take requests: the outbox holds the events until it is back.
- The gateway keeps serving. Its denylist goes stale, bounded by the token lifetime.

Failing readiness would take the whole service out of the load balancer for a dependency it can work without.

## Consequences

- Delivery is at least once. Every consumer must be idempotent; the inbox and the idempotent effects above are how.
- An event reaches other services up to one relay interval after the commit, plus the broker's latency.
- The outbox table grows. Published rows are kept for inspection; pruning them is left for when it matters.
- The order of events is kept by the relay but not guaranteed across redeliveries. Consumers that care compare times, e.g. the gateway keeps the latest revocation.
