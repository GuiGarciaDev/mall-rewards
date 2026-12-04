# Phase 04 — Messaging, the Purchases service and session revocation

This phase connects the services through RabbitMQ:

- Identity publishes users and session revocations through a transactional outbox.
- Purchases becomes a full service: stores, submission, an asynchronous validation worker with delay and dead-letter queues, admin review, and the customer's own purchases.
- The gateway consumes the revocations into a denylist, so the access token of a revoked session stops working within seconds instead of at its expiry.

## What was implemented

### `libs/contracts`

- The envelope (`eventId`, `eventType`, `eventVersion`, `occurredAt`, `correlationId`, `payload`) and `defineMessage`, which pairs a type and version with a Zod schema.
- Identity: `UserRegistered`, `SessionRevoked` (with the reason) and `AllSessionsRevoked`.
- Purchases: `StoreRegistered`, `StoreUpdated`, `PurchaseApproved`, `PurchaseRejected` and the `ValidatePurchase` command.
- `MESSAGE_CONTRACTS` lists every message. The contract tests parse a fixture of each and refuse invalid ones.

### `libs/messaging`

- **`AmqpConnection`:** reconnects with backoff, and redeclares the topology and restarts the consumers on every connection.
- **`declareTopology`:** declares the topic exchange `mall.events` and each consumer queue, with three optional companions: `<q>.dlq`, `<q>.delay` (delays the application schedules) and `<q>.retry` (the consumer's own delayed retries). The waiting queues use per-message expiration, and dead-letter back to `<q>`.
- **`ConfirmPublisher`:** publishes on a confirm channel with a timeout. An unconfirmed publish is an error.
- **`MessageProcessor` and `AmqpConsumer`:**
  - each message is parsed against its contract; an invalid one goes to the DLQ at once;
  - the inbox check is optional;
  - 3 immediate attempts with exponential backoff and jitter;
  - then the policy: DLQ, or the retry queue up to `maxDelays` times;
  - a message is acked only after its forwarded copy is confirmed;
  - the correlation id is carried into the logs.
- **`PostgresOutbox`, `OutboxRelay` and `PostgresInbox`:**
  - the outbox rows are written in the caller's transaction;
  - the relay takes batches in order with `SKIP LOCKED`, publishes with confirms and marks a row only after its confirm;
  - `processed_messages` is claimed in the transaction of the effect.
- **`MessagingRuntime`:** starts and stops the connection, the relays and the consumers with the Nest lifecycle.

Details and reasons: [ADR 0015](../../adr/0015-messaging-outbox-and-retries.md).

### Identity

- `UserRegistered` is written to the outbox in the same transaction as the user. The relay runs inside the Identity service; the seeded admin's event waits there too.
- Logout, refresh token reuse and `DELETE /auth/sessions/{id}` publish `SessionRevoked`.
- Logout from all sessions publishes one `SessionRevoked` per open session, plus `AllSessionsRevoked`.
- Sessions live in Redis, so the event is written before the revocation (ADR 0015).
- The broker is a non-critical readiness check.

### Gateway

- **Consumer** `gateway.session-revocations`: it writes `gateway:revoked-session:<sid>` and `gateway:revoked-before:<userId>` in the gateway's own Redis.
  - Each entry expires one access token lifetime after the revocation.
  - A Lua script keeps the latest time, so repeated and out-of-order events change nothing.
- **The check:** after the signature, a token whose `sid` is denied, or whose `iat` is before the user's revocation (whole seconds), gets 401.
- **Failure:** it fails open if Redis cannot be read. [ADR 0016](../../adr/0016-gateway-session-denylist.md).
- **Routing:** `/api/purchases/*` is routed to the Purchases service.

### Purchases

**Domain** (on top of Phase 3):

- the `Store` aggregate: name, immutable CNPJ, a fixed category and `active`, with a revision;
- the Brasília submission day and the limit of 10;
- `resolveReview` requires a store and an amount for an approval;
- an UNDER_REVIEW decision keeps the amount and issue date SEFAZ reported.

**Application:**

- `SubmitPurchase`, `ListCustomerPurchases`, `GetCustomerPurchase`;
- `RegisterStore`, `UpdateStore`, `GetStore`, `ListStores`;
- `ValidateSubmission`, the worker;
- `ListReviewQueue`, `ResolveReview`;
- `RecordCustomer`, `ReprocessValidationDeadLetters`.

**Infrastructure:**

- **Prisma.** The tables are `stores`, `purchases` (`UNIQUE (invoice_key)`, amount as `bigint` cents), `daily_submissions`, `customers`, `outbox_messages` and `processed_messages`.
- **Changing a purchase** happens under `SELECT … FOR UPDATE`, together with the inbox claim and the outbox, in one transaction.
- **The daily slot** is claimed by a conditional upsert in the same transaction as the insert.
- **Consumers:**
  - `purchases.validation`, with its delay queue for the SEFAZ retries and its retry queue for the worker's failures;
  - `purchases.customers`, which keeps the customer's CPF from `UserRegistered`.
- **The validation DLQ** is read and reprocessed through the broker with confirms.
- **Seed:** the Demo Store, CNPJ `11.222.333/0001-81`, category FASHION; idempotent.
- **Packaging:**
  - the multi-stage `apps/purchases/Dockerfile` (non-root, healthcheck, `migrate` target);
  - compose services `purchases-migrate`, `purchases-seed` and `purchases`;
  - `npm run purchases:migrate`, `purchases:seed` and `purchases:start`.

**HTTP API** (through the gateway at `/api/purchases`):

| Method and path                                    | Role     | Answers                                                                        |
| -------------------------------------------------- | -------- | ------------------------------------------------------------------------------ |
| `POST /purchases`                                  | CUSTOMER | 202 new · 200 own key again · 409 another customer's key · 422 · 429           |
| `GET /purchases?status=&page=&pageSize=`           | CUSTOMER | the customer's purchases, newest first                                         |
| `GET /purchases/{id}`                              | CUSTOMER | detail; another customer's purchase is 404                                     |
| `POST /purchases/admin/stores`                     | ADMIN    | 201, `StoreRegistered`; 409 for a CNPJ already registered                      |
| `GET /purchases/admin/stores`, `GET …/stores/{id}` | ADMIN    | list and detail                                                                |
| `PATCH /purchases/admin/stores/{id}`               | ADMIN    | name, category, `active`; `StoreUpdated` only when something changed           |
| `GET /purchases/admin/review-queue`                | ADMIN    | purchases `UNDER_REVIEW`, oldest first                                         |
| `POST /purchases/admin/purchases/{id}/review`      | ADMIN    | `APPROVE`/`REJECT` with a reason (and `amountCents` when SEFAZ never answered) |
| `GET /purchases/admin/validation-dlq`              | ADMIN    | messages in the validation DLQ                                                 |
| `POST /purchases/admin/validation-dlq/reprocess`   | ADMIN    | moves up to `limit` of them back to the validation queue                       |

Rules decided in this phase are in [ADR 0017](../../adr/0017-purchases-service-rules.md).

## Requirements covered

| ID       | Test(s)                                                                                                                                                                                                                                                                                                                                                                              |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| FR-PU01  | `domain/store.spec.ts` (name bounds, immutable CNPJ, revision only on a change), `application/stores.spec.ts`, the store repository contract (in memory and Prisma), `test/purchases-api.int-spec.ts` (create, 409, update, 403 for a customer)                                                                                                                                      |
| FR-PU02  | `application/stores.spec.ts` (events with the whole store, none for an empty change), `test/purchases-api.int-spec.ts` (outbox rows parsed by the contracts)                                                                                                                                                                                                                         |
| FR-PU03  | `application/submission.spec.ts`, `test/purchases-api.int-spec.ts` (202 `PENDING`, 422), `test/purchases.e2e-spec.ts`                                                                                                                                                                                                                                                                |
| FR-PU04  | `application/validation.spec.ts`, `test/purchases-flow.int-spec.ts` (approved through RabbitMQ and the real fake-sefaz), `test/purchases.e2e-spec.ts` (submit on the compose stack → `eventually` `APPROVED`)                                                                                                                                                                        |
| FR-PU08  | `application/validation.spec.ts` (retry follow-up, window over → DLQ), `test/purchases-flow.int-spec.ts` (1 s interval, 4 s window: SEFAZ failing then back → `APPROVED`; never back → message read from the DLQ and `UNDER_REVIEW`)                                                                                                                                                 |
| FR-PU08b | `test/purchases-flow.int-spec.ts` (contingency key not found → `VALIDATION_DELAYED`; registered in the fake → `APPROVED`; clock past 24 h → `REJECTED`)                                                                                                                                                                                                                              |
| FR-PU09  | `domain/purchase.spec.ts`, `application/review.spec.ts` (store by the key's CNPJ, amount from SEFAZ or the admin, 422 without a store), `test/purchases-api.int-spec.ts` (queue, 409 outside review, 403), `test/purchases-flow.int-spec.ts`                                                                                                                                         |
| FR-PU10  | `application/submission.spec.ts`, the purchase repository contract (paging, status filter, order), `test/purchases-api.int-spec.ts` (another customer's purchase → 404)                                                                                                                                                                                                              |
| FR-PU11  | `application/submission.spec.ts`, `test/purchases-api.int-spec.ts` (200 with the same id and one row; 409; two customers at once → exactly one 202 and one 409)                                                                                                                                                                                                                      |
| FR-PU12  | `domain/submission-day.spec.ts` (Brasília day boundaries), `application/submission.spec.ts`, `test/prisma-repositories.int-spec.ts` (20 simultaneous submissions → exactly 10), `test/purchases-api.int-spec.ts` (429 with `Retry-After`)                                                                                                                                            |
| FR-PU14  | `application/validation.spec.ts`, `application/review.spec.ts`, `test/purchases-flow.int-spec.ts` (`PurchaseApproved` and `PurchaseRejected` read from the broker, with every field)                                                                                                                                                                                                 |
| FR-PU15  | `application/operations.spec.ts`, `test/purchases-flow.int-spec.ts` (reprocessed after SEFAZ is back → `APPROVED`; still away → back in the DLQ), `test/purchases-api.int-spec.ts`                                                                                                                                                                                                   |
| FR-ID12  | `application/use-cases.spec.ts` (Identity), `test/identity-events.int-spec.ts` (outbox row in the registration's transaction, delivered to the broker), `test/purchases-flow.int-spec.ts` (customer copy recorded from the event)                                                                                                                                                    |
| FR-ID15  | `application/use-cases.spec.ts` (Identity: every revocation path and its reason), `test/identity-events.int-spec.ts`                                                                                                                                                                                                                                                                 |
| NFR-G03  | `libs/contracts/src/contracts.spec.ts`, `libs/messaging/src/messaging.int-spec.ts` (a message outside the schema goes to the DLQ and the next ones are processed)                                                                                                                                                                                                                    |
| NFR-G07  | `libs/messaging/src/consumer.spec.ts`, `libs/messaging/src/messaging.int-spec.ts` (the same message twice → one effect; simultaneous inbox claims → one wins), `application/validation.spec.ts`                                                                                                                                                                                      |
| NFR-G08  | `libs/messaging/src/consumer.spec.ts` (attempts, backoff, policy, delay count), `libs/messaging/src/messaging.int-spec.ts` (back from the retry queue, not held behind a longer scheduled delay, DLQ after the last delay)                                                                                                                                                           |
| NFR-G09  | `libs/messaging/src/messaging.int-spec.ts` (failure after the insert → no effect and no outbox row; unconfirmed → not marked; broker paused → pending, then delivered), `test/prisma-repositories.int-spec.ts`, `test/identity-events.int-spec.ts`                                                                                                                                   |
| NFR-PU03 | the purchase repository contract, `test/prisma-repositories.int-spec.ts` (simultaneous submissions of one key → one row), `test/purchases-api.int-spec.ts`                                                                                                                                                                                                                           |
| NFR-PU04 | `test/purchases-flow.int-spec.ts` (fake-sefaz answering in 5 s, submission under 1 s)                                                                                                                                                                                                                                                                                                |
| NFR-PU05 | `infra/config.spec.ts` (relay every 1 s by default)                                                                                                                                                                                                                                                                                                                                  |
| NFR-PU06 | `infra/config.spec.ts`, `domain/validation-policy.spec.ts`, `application/validation.spec.ts`                                                                                                                                                                                                                                                                                         |
| NFR-GW08 | `domain/revocation.spec.ts`, `application/record-revocation.spec.ts`, `application/forward-request.spec.ts` (Gateway), the revocation store contract (in memory and Redis), `test/gateway-revocations.int-spec.ts` (RabbitMQ and Redis: within 5 s, logout-all before and after, repeated and out of order), `test/gateway.e2e-spec.ts` (logout and logout-all on the compose stack) |

Paths under `domain/`, `application/` and `infra/` are in the `src` folder of the service named; `test/` is that service's `test` folder.

## Technical decisions

- [ADR 0015 — Messaging](../../adr/0015-messaging-outbox-and-retries.md): the contracts, the topology with separate delay and retry queues, the outbox and relay, the inbox, the retries and the broker in readiness.
- [ADR 0016 — Session denylist](../../adr/0016-gateway-session-denylist.md): what Identity publishes, the gateway's Redis entries, whole-second comparison and failing open.
- [ADR 0017 — Purchases rules](../../adr/0017-purchases-service-rules.md): what counts towards the daily limit and which day it is, the customer copy, reprocessing the DLQ without overriding a review, the store and amount of a manual approval, and the immutable CNPJ and fixed categories.

## How to run and test

```powershell
npm run setup
npm run test:unit
npm run test:int
npm run test:e2e
npm run test:mutation
npm run req:check
```

On the host instead of compose: `npm run infra:up`, `npm run identity:migrate`, `npm run purchases:migrate`, `npm run purchases:seed`, `npm run build`, then `npm run identity:start`, `npm run purchases:start` and `npm run gateway:start`. The RabbitMQ management UI is on `http://127.0.0.1:15672` with `docker-compose.dev.yml`.

## Measured results

- **Tests:** 1024 unit, 267 integration and 61 E2E, all green.
  - Coverage of the unit run: 97.8% statements, 96.0% branches.
  - The Purchases application and `libs/contracts` are now held to 90%, like the domain folders.
- **Mutation score (Stryker):**
  - **97.5%** on the Purchases domain (target 85%) and **97.0%** on its application layer;
  - 83.5% on `libs/messaging` (its broker and database adapters are covered by the integration tests instead);
  - 92.2% over everything mutated.
- **What the first mutation run found.** It left the Purchases application at 65%, and the survivors pointed to real gaps, now covered by tests:
  - a reprocessed purchase that SEFAZ then rejects;
  - a contingency invoice still within its 24 h when its window ends;
  - a purchase decided by another worker while SEFAZ was being asked;
  - a resubmission at the daily limit, where the in-memory repository answered differently from Postgres (it now claims the slot first, as the database does, and the contract suite pins it);
  - the `x-first-death-*` and `x-last-death-*` headers, which were being copied onto forwarded messages.
  - A redundant duplicate check in `RegisterStore` was removed: the repository already refuses a CNPJ in the same write.
  - The mutants still alive are log messages and fallbacks for fields the code always fills.
- **What the E2E run found.** A customer who submitted right after registering waited 15 minutes: the worker's retry reused the SEFAZ interval, and RabbitMQ only expires the head of a queue. The fix is in ADR 0015: a 5 s retry, in its own `<q>.retry` queue.
- **NFR-GW08.** On the compose stack, a logged-out token gets 401 within the 5 s bound of the test.

## Known limitations and next steps

- **Published outbox rows are kept.** Nothing prunes them yet.
- **The broker is a single node** with durable queues and persistent messages, but no quorum queues. A lost broker volume loses the messages in flight; the outbox only protects what was not yet published.
- **The gateway fails open.** If its Redis is down, a revoked token works until it expires (ADR 0016).
- **Fixed categories.** A new category needs a code change and a new contract version.
- **Next:** Phase 5 — the Wallet, consuming `UserRegistered` and `PurchaseApproved`.
