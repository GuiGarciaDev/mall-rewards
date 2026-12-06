# Phase 06 — Rewards

This phase adds the Rewards service on MongoDB: a catalog of rewards, a redemption saga with the Wallet, and vouchers validated once at the counter. It completes the MVP.

- An admin keeps the catalog: parking, cinema tickets and store discounts, each with its own fields, a points cost, a stock and a display period.
- A customer redeems a reward: a unit is reserved, the Wallet is asked for the points, and the answer issues a voucher or gives the unit back.
- A redemption the Wallet does not answer in time fails and gives its unit back; a debit that arrives later is reversed.
- The customer sees their vouchers and a QR code; the admin validates a voucher once, within 30 days.

## What was implemented

### `libs/messaging`

- **A MongoDB outbox and inbox** (ADR 0019): `MongoOutbox`, `MongoOutboxRelay` (batches leased with `leasedBy`/`leasedUntil`), `MongoInbox`, and `createMongoMessagingIndexes` (pending messages, a week's TTL on the published ones, the inbox).
- `OutboxStore<Client>`: the port `EventOutboxWriter` writes to, now implemented by the Postgres and the MongoDB outbox.
- `BackgroundWorker`: what the runtime starts and stops, for the relays and the Rewards timeout job.

### Rewards

**Domain:**

- `Reward`: the types `PARKING` (`hours`, 1–24), `CINEMA` (`tickets`, 1–10) and `STORE_DISCOUNT` (`storeId`, `percentOff`, 1–100); the fields of another type are refused; displayed from `displayFrom` (included) to `displayUntil` (excluded) while active; a snapshot for redemptions and vouchers;
- `Redemption`: `PENDING_DEBIT` → `ISSUED` | `FAILED` (`INSUFFICIENT_BALANCE`, `TIMEOUT`); overdue strictly after its deadline; a late debit of a timed-out redemption cancels it once;
- `Voucher`: valid for 30 days, expired from the instant it turns 30 days old, used once, with its status computed from the clock;
- voucher codes: 12 symbols of Crockford's base32, each from its own draw; what a person types is normalized;
- `StoreCopy`: the local copy of a store, kept by revision.

**Application:**

- `CreateReward`, `ChangeReward` (never the type nor the stock), `AdjustRewardStock`, `GetReward`, `ListRewards`;
- `BrowseCatalog` and `GetCatalogReward`: displayed now, in stock, active, and not of an inactive store, cheapest first;
- `RequestRedemption`: under the lock, a replay by `Idempotency-Key`, then the reservation, the redemption and `DebitRequested` in one transaction;
- `ConfirmDebit`, `RejectDebit` and `ExpireOverdueRedemptions`: the saga's transitions, each conditional on the state it leaves;
- `ListMyVouchers`, `GetMyVoucher`, `UseVoucher`; `SyncStore`.

**Infrastructure:**

- **MongoDB.** Mongoose discriminators on `rewards` with `strict: 'throw'`, and a collection validator that refuses a reward without the fields of its type, with those of another type, or with a negative stock, also when written directly. Indexes come from `migrate`, never from start-up. Every saga write is a transaction (`snapshot` reads, `majority` writes) on the single-node replica set.
- **Stock.** A reservation is one `$inc: -1` conditional on `stock > 0` and the display period; an adjustment is one conditional `$inc` within 0 and the maximum.
- **Idempotency.** A unique index on `{ customerId, idempotencyKey }`; before it, a Redis lock per customer and reward (`SET NX PX`, compare-and-delete release) that fails open.
- **Consumers:**
  - `rewards.stores`: `StoreRegistered` and `StoreUpdated`, no inbox (the copy is kept by revision);
  - `rewards.debits`: `PointsDebited` and `PointsDebitRejected`, with the inbox. A message no retry can fix (a debit of a redemption failed for its balance, a rejection of an issued one, an unknown redemption) goes to the DLQ at once.
  - Each has a DLQ and a 5 s retry queue, retried for `REWARDS_RETRY_WINDOW_MS` (1 h by default).
- **The timeout job** fails the redemptions pending past `REDEMPTION_TIMEOUT_MS` (60 s by default), every `REDEMPTION_SWEEP_INTERVAL_MS`, a batch of 100 at a time.
- **Readiness.** The database is critical; the lock and the broker are reported as `degraded`.
- **Packaging:**
  - the multi-stage `apps/rewards/Dockerfile` (non-root, healthcheck); the same image runs the `rewards-migrate` job. The workspace is in every other Dockerfile (ADR 0010);
  - compose services `redis-rewards` (`noeviction`, 32 MB, not persisted), `rewards-migrate` and `rewards`; the gateway routes `/api/rewards` to it;
  - `npm run rewards:migrate` and `rewards:start`.

**HTTP API** (through the gateway at `/api/rewards`):

| Method and path                                                      | Role            | Answers                                                                                                    |
| -------------------------------------------------------------------- | --------------- | ---------------------------------------------------------------------------------------------------------- |
| `GET /rewards/catalog?type=&storeId=&fundedBy=&maxPointsCost=&page=` | CUSTOMER, ADMIN | what can be redeemed now, cheapest first; `type` repeatable                                                |
| `GET /rewards/catalog/{id}`                                          | CUSTOMER, ADMIN | 404 when not displayed now                                                                                 |
| `POST /rewards/redemptions` with `Idempotency-Key`                   | CUSTOMER        | 202 requested · 200 same key again · 400 no key · 404 · 409 out of stock or key reused · 422 not available |
| `GET /rewards/redemptions/{id}`                                      | CUSTOMER        | the customer's own; 404 otherwise                                                                          |
| `GET /rewards/vouchers?status=`, `GET /rewards/vouchers/{id}`        | CUSTOMER        | newest first; the status at the moment of the request                                                      |
| `GET /rewards/vouchers/{id}/qr`                                      | CUSTOMER        | `image/svg+xml`, `Cache-Control: private, no-store`                                                        |
| `POST/GET /rewards/admin/rewards`, `GET/PATCH …/{id}`                | ADMIN           | 422 for fields of another type, out of range, or an unknown store                                          |
| `POST /rewards/admin/rewards/{id}/stock-adjustments`                 | ADMIN           | 409 below zero or above the maximum; 422 for zero                                                          |
| `POST /rewards/admin/vouchers/validate`                              | ADMIN           | 200 used now · 404 unknown code · 409 already used · 422 expired                                           |

## Requirements covered

| ID       | Test(s)                                                                                                                                                                                                                                                                                                    |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| FR-RW01  | `domain/reward.spec.ts` (each type, bounds on both sides, a change of fields of another type), `application/catalog.spec.ts` (a change never saves the stock it read), the Rewards store contract, `test/rewards-api.int-spec.ts` (each type, 422s, roles), `test/rewards.e2e-spec.ts`                     |
| FR-RW03  | `domain/reward.spec.ts` (display period bounds), `application/catalog.spec.ts`, the Rewards store contract (filters, cheapest first, pages), `test/rewards-api.int-spec.ts` (sold out, not yet, over, inactive and closed-store rewards hidden; 400 for unknown filters)                                   |
| FR-RW04  | `domain/store.spec.ts`, `application/stores.spec.ts`, the Rewards store contract (highest revision kept), `test/saga.int-spec.ts` (`StoreRegistered` and `StoreUpdated` through RabbitMQ, an older revision after a newer one, a closed store's discount hidden and refused)                               |
| FR-RW05  | `domain/redemption.spec.ts`, `application/redemptions.spec.ts`, `test/rewards-api.int-spec.ts` (202, `DebitRequested` in the outbox, stock read from MongoDB), `test/saga.int-spec.ts`, `test/rewards.e2e-spec.ts`                                                                                         |
| FR-RW06  | `domain/redemption.spec.ts`, `domain/voucher.spec.ts`, `application/redemptions.spec.ts`, `test/rewards-api.int-spec.ts` (voucher and QR code, the owner's only), `test/saga.int-spec.ts`, `test/rewards.e2e-spec.ts`                                                                                      |
| FR-RW07  | `application/redemptions.spec.ts`, `test/saga.int-spec.ts` (a balance short by one point → `FAILED` and the unit back, read from MongoDB; a later debit of it → DLQ)                                                                                                                                       |
| FR-RW08  | `domain/redemption.spec.ts` (overdue only after the deadline), `application/redemptions.spec.ts`, the Rewards store contract, `test/saga.int-spec.ts` (Wallet stopped → `FAILED` and the unit back; Wallet back → `RedemptionCancelled` → `REVERSAL` and the balance restored)                             |
| FR-RW09  | `domain/voucher.spec.ts`, `application/vouchers.spec.ts` (simultaneous uses), the Rewards store contract, `test/rewards-api.int-spec.ts` (second use 409; at 30 days minus 1 ms valid, at 30 days 422), `test/rewards.e2e-spec.ts`                                                                         |
| FR-RW10  | `application/vouchers.spec.ts`, the Rewards store contract, `test/rewards-api.int-spec.ts`                                                                                                                                                                                                                 |
| FR-RW11  | `domain/voucher.spec.ts`, `application/vouchers.spec.ts`, `test/rewards-api.int-spec.ts` (only an admin; who and when stored), `test/rewards.e2e-spec.ts`                                                                                                                                                  |
| NFR-RW01 | `domain/reward.spec.ts`, the Rewards store contract, `test/mongo-adapters.int-spec.ts` (`PARKING` without hours rejected by the schema and by the validator on a direct insert; the indexes)                                                                                                               |
| NFR-RW02 | `test/mongo-adapters.int-spec.ts` (a replica set; a transaction that throws keeps no stock reservation)                                                                                                                                                                                                    |
| NFR-RW03 | `application/redemptions.spec.ts`, the Rewards store contract (10 simultaneous transactions for 3 units → 3), `test/mongo-adapters.int-spec.ts` (a negative `$inc` refused by the validator), `test/saga.int-spec.ts` (10 customers at once for 3 units → 3 vouchers, stock 0)                             |
| NFR-RW04 | `application/redemptions.spec.ts` (without the lock, still one redemption), the Rewards store contract, `test/mongo-adapters.int-spec.ts` (the Redis lock: waits, refuses after the wait, fails open), `test/rewards-api.int-spec.ts`, `test/saga.int-spec.ts` (one key twice at once → one id, one debit) |
| NFR-RW05 | `domain/voucher.spec.ts`, `application/redemptions.spec.ts` (a taken code drawn again), `test/voucher-codes.spec.ts` (10 000 codes distinct, all 32 symbols used, consecutive codes unrelated)                                                                                                             |

Paths under `domain/`, `application/` and `infra/` are in `apps/rewards/src`; `test/` is `apps/rewards/test`. The MongoDB outbox is tested in `libs/messaging/src/mongo-outbox.int-spec.ts` (NFR-G07, NFR-G09).

## Technical decisions

- [ADR 0019 — Rewards](../../adr/0019-rewards-catalog-saga-and-vouchers.md): discriminators with a collection validator, the conditional stock decrement, the saga and its timeout, the unique index and the fail-open lock for idempotency, the leased MongoDB outbox, the voucher codes.

## How to run and test

```powershell
npm run setup
npm run test:unit
npm run test:int
npm run test:e2e
npm run test:mutation
npm run req:check
```

On the host instead of compose: `npm run infra:up`, the migrations and seeds of the earlier phases, `npm run rewards:migrate`, `npm run build`, then each service's `start` script and `npm run rewards:start`. The Rewards Redis is on `127.0.0.1:6382` with `docker-compose.dev.yml`.

## Measured results

- **Tests:** 1310 unit, 369 integration and 71 E2E, all green.
  - Coverage of the unit run: 98.2% statements, 96.9% branches.
  - The Rewards domain and application are held to 90%, like the other services.
- **Mutation score (Stryker):**
  - **98.7%** on the Rewards domain and **96.8%** on its application layer; 98.8% on its in-memory adapters;
  - 94.4% over everything mutated, in 19 minutes, before `develop` stopped mutating the in-memory adapters that only serve unit tests (ADR 0005); the Rewards ones are left out with them.
  - The survivors are equivalent: an empty title replaced before validation, a store lookup of an id that exists nowhere, and a `FAILED` check whose reason only a failed redemption has. One was not: the in-memory lookup by `Idempotency-Key` ignored the key and no test noticed; the store contract now looks up another key of the same customer.
- **Seen failing:**
  - without `stock: { $gt: 0 }` the 10 simultaneous transactions take more than 3 units;
  - without the session on the reservation, the aborted transaction of NFR-RW02 keeps it;
  - without the compensations (unit given back, `RedemptionCancelled`) the saga tests fail;
  - with out-of-stock and used vouchers mapped to 422 and the QR code cacheable, the API tests fail;
  - the Rewards E2E fails with the Wallet stopped;
  - in the MongoDB outbox, publishing what a batch found instead of what it leased publishes messages twice under 4 relays.
- **What the integration run found.**
  - A debit for an unknown redemption was retried for an hour before its DLQ; it now goes there at once, like the other messages no retry can fix.
  - The Redis lock tests first ordered the requests with `sleep`; they now wait for the key and for the refused `SET`s of the waiting request, read from `INFO commandstats`.
  - With every suite starting containers at once, the two Purchases suites that build the fake-sefaz image missed their 180 s hook after the Dockerfile change invalidated its cache; run again, they pass.

## Known limitations and next steps

- **MongoDB runs without authentication** in compose: Rewards' database is isolated by the `backend` network only. A user per database, as Postgres has, is Phase 7 hardening.
- **A debit that reaches the Wallet just after the timeout is reversed**, though it was valid. A longer `REDEMPTION_TIMEOUT_MS` makes it rarer; the customer never pays for a voucher they did not get.
- **Merchants (FR-RW02, FR-RW11 for their store, FR-RW12–13) and campaigns (FR-RW14–15)** are P2. In the MVP the admin validates every voucher.
- **The catalog's store copy depends on Purchases' events.** A store registered before Rewards first started is known only once Purchases publishes it again (any `StoreUpdated`).
- **Next:** the `v1.0.0` release on `main`, then Phase 7 — observability, the BFF and hardening.
