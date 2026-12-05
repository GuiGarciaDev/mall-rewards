# Phase 05 — Wallet

This phase adds the Wallet service: a points ledger fed by events, a balance kept in step with it, earning rules per store category, and a cached balance and cursor-based statement for the customer.

- Approved purchases become points under the rule in force when they were approved.
- Redemptions are debited, or rejected for insufficient balance, and answered through the outbox; a cancelled redemption is reversed.
- An admin manages the earning rules, reads any wallet and makes adjustments with a reason.

## What was implemented

### `libs/contracts`

- Rewards: `DebitRequested` and `RedemptionCancelled`. The Wallet consumes them first; Rewards produces them in Phase 6.
- Wallet: `PointsDebited` and `PointsDebitRejected` (reason `INSUFFICIENT_BALANCE`).
- `STORE_CATEGORIES`, the fixed list of ADR 0017. A Purchases test pins its `StoreCategory` enum to it.

### Wallet

**Domain:**

- `pointsFor`: `floor(amountCents × multiplier / 10 000)` in `BigInt`, rounded once at the end;
- `balanceAfter`: refuses a negative balance (NFR-WA03);
- `EarningRule`: a category, a multiplier in hundredths (1 to 1000) and a half-open period, which never changes what it already credited (ADR 0018);
- the ledger entries `CREDIT`, `DEBIT`, `REVERSAL` and `ADJUSTMENT`, with signed points and their origin.

**Application:**

- `OpenWallet`, `CreditPurchase`, `DebitRedemption`, `ReverseRedemption`: the consumers' use cases;
- `AdjustBalance`: once per `Idempotency-Key`, 409 when the key is reused for something else;
- `GetBalance` (through the cache), `GetWallet` and `GetStatement` (cursor, types, period);
- `CreateEarningRule`, `ChangeEarningRule`, `DeleteEarningRule`, `ListEarningRules`, `GetEarningRule`.

**Infrastructure:**

- **Postgres.** `wallets` with `CHECK (balance >= 0)`; `ledger_entries` with a sign check per type, `UNIQUE (type, origin_type, origin_id)` and triggers that refuse `UPDATE`, `DELETE` and `TRUNCATE`; `earning_rules` with an exclusion constraint (`btree_gist`) so a category never has two rules at once; the outbox and the inbox.
- **A post** is one transaction: the inbox claim, the duplicate check, a conditional `UPDATE … WHERE balance + points >= 0`, the entry with its `balance_after`, and the events. A unique violation from a simultaneous post of the same origin is retried once and becomes a duplicate.
- **Redis cache.** `wallet:balance:{customerId}` holds the balance and the wallet's version, written through a Lua compare-and-set that keeps the newer version, with a 60 s TTL. Failures are logged and swallowed; the cache only ever serves `GET /wallet/me`.
- **Consumers:**
  - `wallet.users`: `UserRegistered`, no inbox (opening a wallet is idempotent);
  - `wallet.purchases`: `PurchaseApproved`;
  - `wallet.redemptions`: `DebitRequested` and `RedemptionCancelled`, in one queue.
  - Each has a DLQ and a 5 s retry queue, retried for `WALLET_RETRY_WINDOW_MS` (1 h by default).
- **Readiness.** The database is critical; the cache and the broker are reported as `degraded`.
- **Packaging:**
  - the multi-stage `apps/wallet/Dockerfile` (non-root, healthcheck, `migrate` target), and the workspace in every other Dockerfile (ADR 0010);
  - compose services `redis-wallet` (`allkeys-lru`, not persisted), `wallet-migrate` and `wallet`; the gateway routes `/api/wallet` to it;
  - `npm run wallet:migrate` and `wallet:start`.

**HTTP API** (through the gateway at `/api/wallet`):

| Method and path                                                   | Role     | Answers                                                                 |
| ----------------------------------------------------------------- | -------- | ----------------------------------------------------------------------- |
| `GET /wallet/me`                                                  | CUSTOMER | the balance; 0 for a customer without a wallet yet                      |
| `GET /wallet/me/statement?cursor=&type=&from=&to=&limit=`         | CUSTOMER | newest first; `type` repeatable, period on `recordedAt`, half-open      |
| `GET /wallet/admin/wallets/{customerId}`                          | ADMIN    | the balance from the database; 404 for an unknown wallet                |
| `GET /wallet/admin/wallets/{customerId}/statement`                | ADMIN    | the same filters; 404 for an unknown wallet                             |
| `POST /wallet/admin/wallets/{customerId}/adjustments`             | ADMIN    | 201 made · 200 same key again · 409 key reused · 400 no key · 422 · 404 |
| `POST/GET /wallet/admin/earning-rules`, `GET/PATCH/DELETE …/{id}` | ADMIN    | 409 for an overlap, a rule in force or ended; 422 for an invalid one    |

## Requirements covered

| ID       | Test(s)                                                                                                                                                                                                                                                                                                                                   |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| FR-WA01  | `application/ledger-operations.spec.ts` (customers only, idempotent), the ledger contract (in memory and Postgres), `test/wallet-flow.int-spec.ts` (`UserRegistered` through RabbitMQ; a purchase arriving first), `test/wallet.e2e-spec.ts`                                                                                              |
| FR-WA02  | `domain/points.spec.ts` (R$ 9.99 → 9; 2× → 19; property test), `domain/ledger-entry.spec.ts`, `application/ledger-operations.spec.ts` (rule at the approval, not at consumption; unknown category at 1×), `test/wallet-flow.int-spec.ts`, `test/wallet.e2e-spec.ts` (R$ 199.90 → 199 points)                                              |
| FR-WA03  | `domain/earning-rule.spec.ts` (period bounds, overlap, what may change), `application/rules.spec.ts`, the rule repository contract, `test/prisma-adapters.int-spec.ts` (exclusion constraint by direct SQL; two simultaneous overlapping rules → one), `test/wallet-api.int-spec.ts`                                                      |
| FR-WA04  | `domain/ledger-entry.spec.ts`, `application/ledger-operations.spec.ts`, `test/wallet-flow.int-spec.ts` (rule id and multiplier read from the ledger)                                                                                                                                                                                      |
| FR-WA05  | `domain/ledger-entry.spec.ts`, the ledger contract, `test/prisma-adapters.int-spec.ts` (`UPDATE`, `DELETE` and `TRUNCATE` refused; sign per type checked by the database)                                                                                                                                                                 |
| FR-WA06  | `application/ledger-operations.spec.ts` (whole balance passes, one point more rejected), `test/wallet-flow.int-spec.ts` (`PointsDebited` and `PointsDebitRejected` read from the broker)                                                                                                                                                  |
| FR-WA07  | `application/ledger-operations.spec.ts`, `test/wallet-flow.int-spec.ts` (reversal restores the balance; a cancellation without a debit ends in the DLQ)                                                                                                                                                                                   |
| FR-WA08  | `application/queries.spec.ts` (cursor, filters, opaque cursor refused when malformed), the ledger contract, `test/wallet-api.int-spec.ts`, `test/wallet.e2e-spec.ts`                                                                                                                                                                      |
| FR-WA09  | `application/ledger-operations.spec.ts` (once per key, 409 on reuse), `application/queries.spec.ts`, `test/wallet-api.int-spec.ts` (201/200/409/400/422/404, roles)                                                                                                                                                                       |
| NFR-WA01 | `application/ledger-operations.spec.ts`, the ledger contract, `test/wallet-flow.int-spec.ts` (the same event twice → one entry; a failure after the commit and before the ack → redelivered → one entry)                                                                                                                                  |
| NFR-WA02 | the ledger contract, `test/prisma-adapters.int-spec.ts` (balance 100, 10 simultaneous debits of 20 → exactly 5 and a balance of 0; simultaneous posts of one origin → one entry)                                                                                                                                                          |
| NFR-WA03 | `domain/points.spec.ts`, the ledger contract, `test/prisma-adapters.int-spec.ts` (a negative balance written by direct SQL is refused by the `CHECK`)                                                                                                                                                                                     |
| NFR-WA04 | the balance cache contract (in memory and Redis: an older version never replaces a newer one), `application/queries.spec.ts`, `test/prisma-adapters.int-spec.ts` (TTL; Redis away → miss, no error), `test/wallet-api.int-spec.ts`, `test/wallet-flow.int-spec.ts` (cached read → credit → next read reflects it), `infra/config.spec.ts` |

Paths under `domain/`, `application/` and `infra/` are in `apps/wallet/src`; `test/` is `apps/wallet/test`.

## Technical decisions

- [ADR 0018 — Wallet](../../adr/0018-wallet-ledger-balance-and-cache.md): the balance column kept with the ledger, the conditional update, the append-only ledger, integer multipliers and rules that never change the past, wallet creation from either event, the versioned cache.

## How to run and test

```powershell
npm run setup
npm run test:unit
npm run test:int
npm run test:e2e
npm run test:mutation
npm run req:check
```

On the host instead of compose: `npm run infra:up`, `npm run identity:migrate`, `npm run purchases:migrate`, `npm run purchases:seed`, `npm run wallet:migrate`, `npm run build`, then `npm run identity:start`, `npm run purchases:start`, `npm run wallet:start` and `npm run gateway:start`. The wallet's Redis is on `127.0.0.1:6381` with `docker-compose.dev.yml`.

## Measured results

- **Tests:** 1176 unit, 311 integration and 66 E2E, all green.
  - Coverage of the unit run: 98.1% statements, 96.5% branches.
  - The Wallet domain and application are held to 90%, like the other services.
- **Mutation score (Stryker):**
  - **100%** on the Wallet domain (target 85%) and **98.8%** on its application layer; 100% on its in-memory adapters;
  - 93.5% over everything mutated.
  - The one Wallet mutant alive is equivalent: a reversal that opens the wallet, which its debit already opened.
- **What the first mutation run found.** It left the Wallet application at 72% and the domain at 85%:
  - the messages and codes of the errors, which the API returns, were not checked anywhere;
  - a cursor of `"12 "` was only refused by the anchor of a regex, since `Number('12 ')` is 12;
  - the cursor of a page was only checked with pages of two, where the first and the last entry are neighbours;
  - nothing showed that one origin id under two origin types is two origins;
  - the use cases' refusal of a ledger outcome that must never happen had no test.
  - A redundant overlap check in `CreateEarningRule` and `ChangeEarningRule` was removed: the repository refuses it, and the exclusion constraint has the last word under races.
- **Seen failing.** Without `AND balance + points >= 0` in the conditional update, the 10 simultaneous debits overdraw the wallet and the integration tests of NFR-WA02 and NFR-WA03 fail.
- **What the integration run found.** The readiness test assumed the cache client had connected; with a random test order it can run first and see the cache `down`. Run alone, it failed; it now waits for the cache with `eventually`.

## Known limitations and next steps

- **Expiration (FR-WA10, P2)** is not built. The schema already has the `EXPIRATION` type; FIFO needs the unspent credits, which the ledger can compute.
- **A rule credited wrongly** stays: ending it stops new credits, and the purchases already credited need an admin adjustment.
- **The cache can be stale for up to 60 s** after a lost write. Decisions never read it.
- **`DebitRequested` and `RedemptionCancelled` have no producer yet.** The integration tests publish them; Phase 6 brings Rewards.
- **The integration suites start their own containers in parallel.** With the compose stack also running, RabbitMQ containers missed their 30 s start on this machine; stop the stack (`docker compose stop`) before `npm run test:int`.
- **Next:** Phase 6 — Rewards: the catalog, the redemption saga against these messages, vouchers.
