# ADR 0019 — Rewards: catalog, redemption saga, idempotency and vouchers

- **Status:** accepted
- **Date:** 2026-12-05
- **Extends:** ADR 0003 (database per service), ADR 0015 (messaging), ADR 0018 (the Wallet's side of the saga)

## Context

Phase 6 builds Rewards on MongoDB. An admin keeps a catalog of three kinds of reward, a customer redeems one for points held by the Wallet, and the counter validates the voucher once (FR-RW01, FR-RW03–11). The requirements leave open:

- how three shapes of reward share one collection and stay valid when written by something other than the service (NFR-RW01);
- how the stock never goes below zero under simultaneous redemptions (NFR-RW03);
- how a retried request makes one redemption, also when both copies arrive at once (NFR-RW04);
- the states of the saga, and what happens to a debit that arrives after the redemption gave up (FR-RW05–08);
- how events leave MongoDB reliably, as ADR 0015 does for Postgres;
- what a voucher code looks like and how it is validated (FR-RW09, NFR-RW05).

## Decision

### The catalog (FR-RW01, NFR-RW01)

**One `rewards` collection with Mongoose discriminators on `type`:** `PARKING` (`hours`, 1–24), `CINEMA` (`tickets`, 1–10) and `STORE_DISCOUNT` (`storeId`, `percentOff`, 1–100). Every schema is `strict: 'throw'`, so a field of another type is an error, not a field dropped in silence.

**The domain is the first guard.** `Reward` refuses the fields of another type, missing or out-of-range ones, a `STORE` funder for anything but a store discount, and a display period that ends before it starts. The API answers 422 with the domain's message.

**A collection validator is the last guard.** `migrate` creates `rewards` with a `$jsonSchema`-like query validator: `stock >= 0`, `pointsCost >= 1`, and, per type, its own fields present and the others absent. A direct insert of a `PARKING` reward without `hours`, or an `$inc` that takes the stock below zero, is refused by MongoDB itself. Indexes are created by `migrate`, never by Mongoose at start-up (`autoIndex: false`): `type + pointsCost`, `storeId` (sparse), `active + pointsCost`, and those of the redemptions and vouchers below.

**The type and the stock never change through `PATCH`.** A type change would be a new reward; the stock moves only by `POST …/stock-adjustments` with a signed delta, one conditional `$inc` that keeps it within 0 and 1 000 000.

**Stores are a local copy (FR-RW04).** `StoreRegistered` and `StoreUpdated` carry the whole store and its `revision`; the copy is an upsert filtered by `revision < incoming`, so a late or repeated event never brings an older state back and the consumer needs no inbox. A discount of an inactive store is hidden from the catalog and cannot be redeemed.

### Stock (NFR-RW03)

**The reservation is one conditional update:** `updateOne({ _id, stock: { $gt: 0 } }, { $inc: { stock: -1 } })` inside the redemption's transaction. No document matched means out of stock (409). The document lock serializes simultaneous reservations, so a stock of three gives exactly three, whatever the number of requests. Giving a unit back (`FAILED` for any reason) is an `$inc: 1` in the transaction that fails the redemption.

### The saga (FR-RW05–08)

```text
            PointsDebited
PENDING_DEBIT ──────────────────────► ISSUED (voucher)
      │
      ├── PointsDebitRejected ──────► FAILED (INSUFFICIENT_BALANCE), unit given back
      │
      └── deadline passed ──────────► FAILED (TIMEOUT), unit given back
                                         │
                                         └── PointsDebited arrives late ──► RedemptionCancelled
                                                                            (the Wallet reverses it)
```

- **The request** reserves a unit, inserts the redemption with a `debitDeadline` and writes `DebitRequested` to the outbox, in one transaction. The API answers 202 with the redemption; the customer follows it by id.
- **The timeout job** sweeps `PENDING_DEBIT` redemptions whose deadline has passed (`REDEMPTION_TIMEOUT_MS`, 60 s by default; strictly after the deadline) every `REDEMPTION_SWEEP_INTERVAL_MS`. Each one is read again inside its transaction, since the Wallet's answer may have settled it meanwhile.
- **Every transition is conditional on the state it leaves** (`updateOne({ _id, status: from })`). The consumer and the job may race for one redemption; the loser sees no document matched, its transaction is aborted and the message is retried against the new state.
- **A debit after a timeout** marks the redemption `cancelledAt` and publishes `RedemptionCancelled` once; the Wallet answers with a `REVERSAL` entry (ADR 0018). The redemption stays `FAILED`: its unit is already back on sale.
- **A message no retry can fix goes to the DLQ at once:** a debit for a redemption that failed for the balance, a rejection of an issued one, or a redemption that does not exist (the Wallet only answers requests this service committed). Duplicates of a message already applied are acknowledged through the inbox.

### Idempotency of `POST /rewards/redemptions` (NFR-RW04)

- **`Idempotency-Key` is required** and is a UUID (400 otherwise), lower-cased before use.
- **The unique index `{ customerId, idempotencyKey }` is the guarantee.** A retry finds the redemption by key and gets it back with 200, whatever happened to the reward since. The same key for another reward is 409. Two copies that both miss the lookup race to the insert; the loser's transaction fails on the index, is rolled back with its stock reservation, and replays the winner's redemption.
- **A Redis lock per (customer, reward) comes first** (`SET NX PX`, released by a compare-and-delete script), so two simultaneous copies do not both reserve a unit only for one to give it back. A request that cannot take the lock within `REDEMPTION_LOCK_WAIT_MS` gets 409, "a request in progress".
- **The lock fails open.** With Redis away, redemptions go on and the unique index still makes one redemption per key; the cost is a reservation that is rolled back. Readiness reports the lock as `degraded`, not down.

### The outbox and the inbox on MongoDB

ADR 0015's outbox, with MongoDB's tools instead of `FOR UPDATE SKIP LOCKED`:

- **`outbox_messages`** is written in the business transaction, ordered by `createdAt` and the message's `position` within its transaction.
- **A relay batch takes a lease:** it picks the oldest free messages (never leased, or whose `leasedUntil` passed), sets `leasedBy` and `leasedUntil` on those still free, then publishes only the ones it holds. Two relays never publish the same message from a live lease; a relay that dies leaves its messages free once the 30 s lease ends. A message the broker did not confirm is released for the next batch.
- **Published messages are kept a week** by a TTL index restricted to documents with `publishedAt`.
- **`processed_messages`** is the inbox: a unique `{ consumer, messageId }`, claimed inside the consumer's transaction.
- `libs/messaging` gains an `OutboxStore<Client>` port, so `EventOutboxWriter` serves both stores, and a `BackgroundWorker` interface for the relays and the timeout job.

### Transactions (NFR-RW02)

MongoDB runs as a single-node replica set. Every write of the saga is a `withTransaction` with `snapshot` reads and `majority` writes, which retries transient errors and commit-unknown results.

### Vouchers (FR-RW06, FR-RW09–11, NFR-RW05)

- **The code is 12 symbols of Crockford's base32** (`0-9`, `A-Z` without `I`, `L`, `O`, `U`), each from its own draw of `crypto.randomInt`: 60 bits, nothing sequential, nothing read as another symbol. It is shown as `XXXX-XXXX-XXXX`; what a person types is normalized (case, spaces, hyphens) before the lookup. A unique index on the code backs it; a collision draws again, up to three times.
- **One voucher per redemption**, by a unique index on `redemptionId`, issued in the transaction that moves the redemption to `ISSUED`. It copies the reward as it was, so later catalog changes do not change it.
- **Valid for 30 days**, expired from the instant `issuedAt + 30 days` on. The status is computed from the clock (`ISSUED`, `USED`, `EXPIRED`), not stored, so no job has to expire vouchers.
- **Single use:** `updateOne({ code, usedAt: null }, { $set: { usedAt, usedBy } })`. A second use is 409, an expired voucher 422.
- **The QR code** is an SVG of the code, generated on request and sent with `Cache-Control: private, no-store`.
- **In the MVP the admin validates every voucher (FR-RW11).** Validation by a merchant of their own store is P2.

## Consequences

- The stock and the single use of a voucher hold under concurrency through conditional updates the database applies atomically, tested with real simultaneous requests.
- Two guards for the catalog (domain and validator) mean a change of the rules is made in both; the integration tests write directly to MongoDB to check the second one.
- A redemption may wait up to the timeout for a Wallet that is away; it then fails and its unit is back on sale. A debit that arrives later is reversed, so the customer never pays for a voucher they did not get.
- A timeout between the Wallet's debit and its answer reverses a valid debit. A longer timeout makes it rarer; the reversal keeps it correct.
- **MongoDB runs without authentication in compose.** The service's database is isolated only by the network (`backend`). Users per database, as Postgres has, are a hardening step for Phase 7.
