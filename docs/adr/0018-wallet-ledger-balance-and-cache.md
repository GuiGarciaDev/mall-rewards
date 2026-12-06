# ADR 0018 — Wallet: ledger, balance, earning rules and the balance cache

- **Status:** accepted
- **Date:** 2026-12-05
- **Extends:** ADR 0003 (database per service), ADR 0015 (messaging), ADR 0017 (fixed store categories)

## Context

Phase 5 builds the Wallet. It credits points for approved purchases, debits them for redemptions and shows the customer a balance and a statement (FR-WA01–09). The requirements leave open:

- where the balance lives, and how concurrent debits stay non-negative (NFR-WA02, NFR-WA03);
- how the ledger is made immutable (FR-WA05);
- how a rule's multiplier is stored without floats, and which rule applies (FR-WA02–04, NFR-G04);
- what happens when a purchase arrives before the customer's wallet;
- how the statement pages (FR-WA08);
- how the Redis cache stays correct under concurrent writes (NFR-WA04).

## Decision

### Wallet and balance

**One wallet per customer**, keyed by the customer's id:

```sql
wallets (customer_id uuid PRIMARY KEY, balance bigint NOT NULL CHECK (balance >= 0),
         version bigint NOT NULL, created_at timestamptz NOT NULL)
```

**The balance is a column, kept in the same transaction as the ledger.** Every entry changes the balance and inserts one row in `ledger_entries`, in the same transaction. Summing the ledger on every read would make the balance query grow with the customer's history. The column makes it a primary-key lookup. An integration test checks the invariant `balance = SUM(points)` after the concurrency tests.

**A debit is one conditional update:**

```sql
UPDATE wallets SET balance = balance - $points, version = version + 1
WHERE customer_id = $id AND balance >= $points
RETURNING balance, version
```

No row back means the balance is insufficient. The row lock serializes debits on one wallet, so the second of two simultaneous debits sees the first one's balance. Ten simultaneous debits of 20 against 100 give exactly five successes.

**Three layers of defense against a negative balance (NFR-WA03):**

- the domain refuses the debit;
- the update's `WHERE` refuses it under concurrency;
- the `CHECK` refuses any write that would get past both, including direct SQL.

**The wallet row is updated before the entry is inserted.** The entry's `sequence` is then taken while the wallet is locked, so the entries of one wallet are numbered in the order their balances were applied.

### The ledger (FR-WA05)

```sql
ledger_entries (
  sequence      bigserial PRIMARY KEY,
  id            uuid UNIQUE NOT NULL,
  customer_id   uuid NOT NULL REFERENCES wallets,
  type          text NOT NULL,           -- CREDIT | DEBIT | REVERSAL | ADJUSTMENT | EXPIRATION
  points        bigint NOT NULL,         -- signed: credits > 0, debits < 0
  balance_after bigint NOT NULL CHECK (balance_after >= 0),
  origin_type   text NOT NULL,           -- PURCHASE | REDEMPTION | ADMIN
  origin_id     text NOT NULL,
  rule_id       uuid NULL,
  multiplier_hundredths integer NULL,
  reason        text NULL,
  actor_id      uuid NULL,
  occurred_at   timestamptz NOT NULL,    -- business time: approvedAt, requestedAt, …
  recorded_at   timestamptz NOT NULL     -- Clock at commit
)
```

**Signed points.** One `SUM` gives the balance. A `CHECK` ties the sign to the type:

- `CREDIT` and `REVERSAL` are positive;
- `DEBIT` and `EXPIRATION` are negative;
- `ADJUSTMENT` is either, never zero.

**The origin is unique per type:** `UNIQUE (type, origin_type, origin_id)`. The inbox already stops a redelivered message. The constraint also stops a second message about the same thing, such as a purchase credited twice under two event ids.

**Immutability.** A `BEFORE UPDATE OR DELETE` row trigger and a `BEFORE TRUNCATE` statement trigger raise an exception. A trigger binds the table's owner too, which a `REVOKE` would not, since the service user owns its tables. A correction is a new entry (`ADJUSTMENT` or `REVERSAL`), never an edit.

**Points are `bigint`.** The domain refuses any result above `Number.MAX_SAFE_INTEGER`, so it never reaches the column.

### Earning rules (FR-WA02–04)

```sql
earning_rules (id uuid PRIMARY KEY, category text NOT NULL, multiplier_hundredths integer NOT NULL,
               valid_from timestamptz NOT NULL, valid_until timestamptz NULL, created_by uuid NOT NULL,
               EXCLUDE USING gist (category WITH =, tstzrange(valid_from, valid_until) WITH &&))
```

**The multiplier is an integer in hundredths.** 100 is 1×, 150 is 1.5×, and the range is 1–1000. Points are `floor(amountCents × multiplier / 10 000)`, computed with `BigInt` and rounded once at the end. R$ 9.99 at 1× gives 9 points. R$ 9.99 at 2× gives 19, where rounding first would give 18.

**The period is half-open**, `[valid_from, valid_until)`, and a `NULL` end means open-ended. The exclusion constraint (`btree_gist`, a trusted extension the service user can create) forbids two rules for one category from overlapping. At any instant, a category therefore has at most one rule. Without a rule, the default applies: 1×, recorded with `rule_id` `NULL`.

**The rule is the one in force at `approvedAt`, not at consumption.** A message redelivered or consumed hours late credits the same points.

**Rules cannot be retroactive:**

- a new rule starts at or after the moment it is created;
- a rule that has started can only have its end moved, and never to before now;
- a rule that has not started can be edited or deleted;
- a rule that has ended cannot change.

Otherwise the points of a purchase would depend on whether its event was consumed before or after the admin's edit.

**Each credit records `rule_id` and `multiplier_hundredths`** (FR-WA04). Since rules that have started do not change, the id is enough to audit the entry, and the copied multiplier lets the statement show it without a join.

**Categories are the fixed list of ADR 0017.** `libs/contracts` holds the list as `STORE_CATEGORIES`, since it is a value both services exchange, not a rule. The Wallet validates rules against it, and a test pins Purchases' `StoreCategory` enum to it. `PurchaseApproved.category` stays a string in version 1, so a category the Wallet does not know gets the default rule instead of failing the credit.

### Consumers

| Queue                | Messages                                | Effect                                                          | Inbox | Policy after immediate retries |
| -------------------- | --------------------------------------- | --------------------------------------------------------------- | ----- | ------------------------------ |
| `wallet.users`       | `UserRegistered`                        | creates the wallet of a `CUSTOMER`; other roles are acked       | no    | delay 5 s, then DLQ            |
| `wallet.purchases`   | `PurchaseApproved`                      | `CREDIT`                                                        | yes   | delay 5 s, then DLQ            |
| `wallet.redemptions` | `DebitRequested`, `RedemptionCancelled` | `DEBIT` + `PointsDebited`, or `PointsDebitRejected`; `REVERSAL` | yes   | delay 5 s, then DLQ            |

**Wallet creation is an upsert from either path.** A `PurchaseApproved` can arrive before `UserRegistered`, since they travel on different queues. The credit upserts the wallet instead of waiting for it. The customer id is trustworthy, because it came from Purchases' own copy of `UserRegistered`. Purchases retries a customer it does not know yet (ADR 0017). The Wallet does not need to: creating a wallet with balance 0 is idempotent. `wallet.users` needs no inbox for the same reason.

**A debit (FR-WA06)** runs in one transaction:

- claims the message;
- runs the conditional update;
- inserts the `DEBIT` entry, with origin `REDEMPTION` and the redemption id;
- writes `PointsDebited` to the outbox.

Insufficient balance, or no wallet at all, writes `PointsDebitRejected` instead (reason `INSUFFICIENT_BALANCE`) and still claims the message. A redelivery is then acked without publishing a second answer, since the outbox already holds the first.

**A debit that arrives after Rewards' 60 s timeout is still applied.** The Wallet does not judge staleness by `requestedAt`, because that would tie it to Rewards' timeout. Rewards answers the late `PointsDebited` with `RedemptionCancelled` (FR-RW08), and the Wallet records the `REVERSAL` (FR-WA07). The reversal points to the debit through the shared origin, and a `REVERSAL` never fails for balance.

**A `RedemptionCancelled` without a debit** cannot happen in the saga, because Rewards only cancels after receiving `PointsDebited`. If one arrives, the handler fails, and after the retries the message lands in the DLQ, where a bug shows up instead of being acked silently.

**Contracts.** `libs/contracts` gets:

- `wallet.ts`: `PointsDebited { redemptionId, customerId, points, entryId, debitedAt }` and `PointsDebitRejected { redemptionId, customerId, reason, rejectedAt }`;
- `rewards.ts`: `DebitRequested { redemptionId, customerId, points, requestedAt }` and `RedemptionCancelled { redemptionId, customerId, cancelledAt }`.

The Rewards messages are defined in Phase 5 because the Wallet consumes them first. Phase 6 produces them.

### API

Routes live under `/wallet`, reached through the gateway at `/api/wallet` (ADR 0009).

| Route                                                 | Who      | Notes                                                    |
| ----------------------------------------------------- | -------- | -------------------------------------------------------- |
| `GET /wallet/me`                                      | customer | balance; a customer without a wallet yet sees 0          |
| `GET /wallet/me/statement`                            | customer | cursor, `type` (repeatable), `from`, `to`, `limit`       |
| `GET /wallet/admin/wallets/{customerId}`              | admin    | 404 for an unknown customer                              |
| `GET /wallet/admin/wallets/{customerId}/statement`    | admin    | same filters                                             |
| `POST /wallet/admin/wallets/{customerId}/adjustments` | admin    | signed `points` ≠ 0, `reason` (1–500), `Idempotency-Key` |
| `GET/POST/PATCH/DELETE /wallet/admin/earning-rules`   | admin    | the rules above; a violation answers 409 or 422          |

**Adjustments (FR-WA09).**

- The `Idempotency-Key` header (a UUID) is required and becomes the entry's origin (`ADMIN`, key). A double-submitted form creates one entry, and the repeat answers 200 with it.
- A negative adjustment that would leave a negative balance answers 422 `INSUFFICIENT_BALANCE`.
- The admin and the reason are recorded on the entry.

**The statement (FR-WA08).**

- **Order:** newest first, by `sequence`, so each page agrees with `balance_after`.
- **Cursor:** opaque, the last `sequence` encoded as base64url. A malformed cursor answers 400.
- **Pages:** `limit` defaults to 20, maximum 100.
- **Filters:** `from` and `to` filter on `recorded_at`, half-open, the same column the order follows. Each entry also shows `occurredAt`.
- **Indexes:** `(customer_id, sequence DESC)` and `(customer_id, type, sequence DESC)`.

### The balance cache (NFR-WA04)

**Its own Redis**, `redis-wallet` (NFR-G31). It is a cache, so it runs with `maxmemory` and `allkeys-lru`. Losing a key costs one database read.

**The value carries the wallet's version:** `wallet:balance:{customerId}` → `{ balance, version }`, with a 60 s TTL. Writes go through a Lua compare-and-set that only replaces a missing key or one with a lower version.

**Writes.** After each commit that changes a wallet, the application layer writes the new `{ balance, version }` through a `BalanceCache` port, outside the transaction.

**Reads.** On a hit, the cached balance is returned. On a miss, the balance is read from Postgres and written back through the same compare-and-set.

**Why the version.** With plain delete-on-write, the following can happen:

1. a reader misses and reads the old balance;
2. a writer commits and deletes the key;
3. the reader writes the old balance back.

The version makes step 3 a no-op.

**Failures.**

- If the post-commit write fails, the key can stay stale until its TTL expires, 60 s at most. The commit is never undone for a cache failure.
- If Redis is down, reads go to Postgres, and readiness reports Redis as `degraded` without failing, as the broker is in ADR 0015.

**The cache is never trusted for a decision.** Debits, adjustments and the check for a missing wallet always read Postgres. The cache only serves `GET` balance.

## Alternatives considered

- **Balance computed from the ledger on every read.** No duplicated state, but the read grows with the history, and a non-negative balance under concurrency would need a lock on something anyway. Rejected.
- **`SELECT … FOR UPDATE` then `UPDATE`.** Correct, but two round trips holding the lock. The conditional update does the same with one statement.
- **Serializable isolation.** It would also prevent the negative balance. Under contention, though, it would answer with serialization failures that need retries, where the row lock just waits.
- **A decimal multiplier (`numeric`).** Postgres would compute it exactly, but the domain would need a decimal library or floats. Integer hundredths keep the domain in integers (NFR-G04).
- **Waiting for `UserRegistered` before crediting**, as Purchases does with its customer copy. It would add a retry path for something an idempotent upsert settles.
- **Rejecting a late `DebitRequested`.** The Wallet would have to know Rewards' timeout, and a clock skew between the two services would decide the outcome. The saga's compensation handles it instead.
- **A mall-wide rule over every category.** It would need a precedence between overlapping rules. One rule per category for a period covers the requirement. A mall-wide campaign is one rule per category.

## Consequences

- The balance is duplicated in `wallets` and in the ledger. One transaction keeps them together, and a test checks the invariant.
- Writes to one wallet are serialized by its row. Wallets do not contend with each other, and the conditional update holds the lock for one statement only.
- After a failed cache write, a customer can see a stale balance for up to 60 s. Decisions never use it.
- Rules are append-mostly. Fixing a wrong rule that has started means ending it and creating a new one, and the purchases credited meanwhile keep their points unless an admin adjusts them.
- FIFO expiration (FR-WA10, P2) will need to know which credits are still unspent. That can be computed from the ledger when the job is built, so nothing in this schema blocks it.
