# ADR 0017 — Purchases service: submission, the daily limit, review and the DLQ

- **Status:** accepted
- **Date:** 2026-12-03
- **Extends:** ADR 0004 (stores in Purchases), ADR 0014 (invoice validation)

## Context

Phase 3 built the rules that decide one purchase. Phase 4 puts them in a service, which raises questions the requirements leave open:

- what counts towards the daily limit, and which day it is;
- what a resubmission returns;
- where the store and the amount of a manual approval come from;
- what reprocessing the DLQ does to a purchase already under review;
- what may change in a store.

## Decision

### Submission (FR-PU03, FR-PU11, NFR-PU03, NFR-PU04)

`POST /purchases` takes the key or the QR code content. Only the key's format and check digit are checked synchronously. The request then answers:

- **202** with `PENDING` for a new key. The purchase and its `ValidatePurchase` command are written in one transaction (outbox), and SEFAZ is only asked by the worker. With SEFAZ answering in 5 s, the submission still answers in well under 1 s.
- **200** with the current receipt for the customer's own key.
- **409** for a key of another customer.
- **422** for a malformed key.

Uniqueness is the database's `UNIQUE (invoice_key)`. Of two simultaneous submissions of a key, the loser's unique violation is turned into the resubmission answer (200 or 409), never a 500.

### The daily limit (FR-PU12)

**What counts.** Ten **new** submissions per customer per day. A resubmission answers from the existing purchase and does not count; a rejected key counts, since SEFAZ was asked about it.

**Which day.** The day is **Brasília's** (UTC−3, no daylight saving since 2019), not UTC's. Under UTC, the day would turn at 21:00 for the customer.

**How it is counted.** The slot is claimed in the same transaction as the insert, by an upsert that only increments while under the limit:

```sql
INSERT … ON CONFLICT (customer_id, day) DO UPDATE SET count = count + 1
WHERE daily_submissions.count < $limit RETURNING count
```

No row back means the limit is reached. Twenty simultaneous submissions by one customer create exactly ten purchases. A submission that loses the unique key race rolls back, and its slot with it.

**The answer.** 429 with `Retry-After` until midnight in Brasília.

### The customer's copy (FR-ID12)

The validation compares the invoice's CPF with the customer's. Purchases keeps its own copy, filled from `UserRegistered`, since no service reads another's database.

A purchase whose customer copy has not arrived yet fails the worker with `CustomerNotKnownYetError`, which is retried. First come the immediate retries, then the consumer's 5-second retry queue (ADR 0015).

### Validation outcomes on the queue (FR-PU04, FR-PU08)

The worker's lookups happen outside the database transaction:

- it asks SEFAZ;
- it looks up the store by the key's CNPJ.

Then, in one transaction, it:

- locks the purchase (`FOR UPDATE`);
- claims the message in the inbox;
- applies the decision;
- writes the events and the follow-up.

**The follow-up** of a decision travels through the outbox too:

- **`VALIDATION_DELAYED`:** a copy of the command goes to `purchases.validation.delay` with the retry interval as its expiration (15 min by default, `VALIDATION_RETRY_INTERVAL_MS`).
- **The 48 h window over:** the purchase moves to `UNDER_REVIEW` with `VALIDATION_WINDOW_EXPIRED`, and the command goes to `purchases.validation.dlq`. The window is `VALIDATION_RETRY_WINDOW_MS` (NFR-PU06).

### Reprocessing the DLQ (FR-PU15)

`POST /purchases/admin/validation-dlq/reprocess` moves up to `limit` messages back to the validation queue. Each one is:

- published with confirms;
- then acked in the DLQ.

Its retry headers are dropped, so it gets the full set of retries again. `GET /purchases/admin/validation-dlq` shows the count.

**What the worker does with a reprocessed message:**

- **A purchase under review because the window expired, not yet reviewed:** validated again. A terminal SEFAZ answer (approved, rejected, or under review for another reason) is applied. SEFAZ still away sends the message back to the DLQ, and the purchase stays where it was.
- **Any other purchase:** the message changes nothing, and is acked. This covers a purchase reviewed meanwhile or decided by another path.

The admin can therefore reprocess the whole DLQ after an outage without overriding a manual decision.

### Review (FR-PU09)

`POST /purchases/admin/purchases/{id}/review` takes `APPROVE` or `REJECT` and a mandatory reason. The reviewer and the time are recorded. A purchase not under review answers 409.

**An approval needs a store and an amount**, because `PurchaseApproved` carries both and the Wallet credits points from them (FR-PU14):

- **The store** is the one registered under the key's CNPJ. To approve an invoice of an unregistered store, the admin registers the store first. Picking any store by hand would let an approval credit the wrong store's campaign. An approval with no store answers 422 (`REVIEW_APPROVAL_INCOMPLETE`).
- **The amount** is the one SEFAZ reported when the purchase has it: issuer mismatch, unregistered or inactive store. Only when SEFAZ never answered (`VALIDATION_WINDOW_EXPIRED`) does the admin type it, from the paper receipt, as `amountCents`.

### Stores (FR-PU01, FR-PU02)

- **The CNPJ cannot change.** It is the store's identity in the keys of every invoice it issues; a different CNPJ is a different store.
- **Deactivating** is an update of `active`. Purchases of an inactive store go to review (ADR 0014).
- **Optimistic concurrency.** Each change increments a revision, and the write only succeeds if the stored revision is still the one read. Of two simultaneous updates, the loser answers 409 instead of silently overwriting the other. An update that changes nothing writes nothing and publishes nothing.
- **The categories are a fixed list:** FASHION, FOOD, ELECTRONICS, HOME, BEAUTY, SPORTS, BOOKS, ENTERTAINMENT, SERVICES and OTHER. Earning rules in the Wallet (Phase 5) are keyed by category, so a free-text category would split one rule into many.
- `StoreRegistered` and `StoreUpdated` carry the whole store, so a consumer never needs an earlier event to know its current state.

## Consequences

- The limit turns at 03:00 UTC, midnight in Brasília. The tests pin both sides of that boundary, and the turn of the year.
- Approving an unregistered store's invoice takes two admin steps. In exchange, every `PurchaseApproved` names a store that exists.
- New categories need a code change and a contract version. That is deliberate while there are no earning rules to migrate.
