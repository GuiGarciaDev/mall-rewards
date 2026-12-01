# Requirements — Mall Rewards

Legend: **FR** functional · **NFR** non-functional · **[P2]** second phase (outside the MVP).

Numbers are targets measured locally (automated tests and k6), not production SLAs.

Every test that covers a requirement carries the ID in its name: `it('FR-PU06: rejects an invoice issued more than 30 days ago')`.

---

## 0. Global

### Architecture

- **NFR-G01** Clean Architecture: `domain` / `application` / `infra`. The domain does not import NestJS, ORMs or messaging libraries.
- **NFR-G02** Database per service: no service accesses another service's database.
- **NFR-G03** Event and command contracts live only in `libs/contracts` (Zod schemas), with `eventVersion`.
- **NFR-G04** Monetary values in cents (integer). Points are integers. Never `float`.
- **NFR-G05** IDs are UUIDs. Dates in UTC, ISO-8601.
- **NFR-G06** Time and ID generation are injected (`Clock`, `IdGenerator`) to allow deterministic tests.

### Messaging

- **NFR-G07** At-least-once delivery with idempotent consumers.
- **NFR-G08** Immediate retry with exponential backoff and jitter (3 attempts); once exhausted, the message follows the consumer's policy (delay or DLQ).
- **NFR-G09** Events published through an outbox, in the same transaction as the state change.

### Security

- **NFR-G10** Each service verifies the JWT (RS256 via JWKS) on its own.
- **NFR-G11** All input is validated; unknown fields are rejected.
- **NFR-G12** Secrets only through environment variables.
- **NFR-G13** Passwords and tokens never appear in logs; CPF appears masked.

### Operations and observability

- **NFR-G14** Configuration validated with Zod at startup (fail fast).
- **NFR-G15** JSON logs (Pino) with `correlationId` on every line.
- **NFR-G16** OpenTelemetry tracing propagated over HTTP and messages.
- **NFR-G17** `/metrics` in Prometheus format.
- **NFR-G18** `/health/live` and `/health/ready`.
- **NFR-G19** Graceful shutdown within 10s after SIGTERM.
- **NFR-G20** Errors in RFC 7807 format.
- **NFR-G21** OpenAPI generated from the code.

### Quality and delivery

- **NFR-G22** Coverage ≥ 90% in `domain` + `application` and ≥ 80% overall; mutation score ≥ 80% in `domain` (Stryker).
- **NFR-G23** Integration tests with Testcontainers and E2E tests of the critical flows.
- **NFR-G24** Multi-stage Dockerfile, non-root user, healthcheck.
- **NFR-G25** Setup with `npm install` + `npm run setup`, no external accounts.
- **NFR-G26** ESLint, Prettier, Conventional Commits, Gitflow, PRs merged only with green CI.
- **NFR-G27** CI: lint → tests → coverage → mutation → `npm audit` → build and publish images to GHCR.

---

## 1. Gateway

### Functional

- **FR-GW01** Prefix routing (`/api/auth`, `/api/purchases`, `/api/wallet`, `/api/rewards`).
- **FR-GW02** Public routes (registration, login, refresh, JWKS) and protected routes.
- **FR-GW03** Protected routes without a valid JWT return 401.
- **FR-GW04** Generates `X-Correlation-Id` when missing and propagates it.
- **FR-GW05** BFF `GET /api/me/home`: balance, last 5 purchases, featured rewards.
- **FR-GW06** The BFF degrades partially if a service fails, flagging the unavailable sections.
- **FR-GW07** Aggregated OpenAPI at `/docs`.

### Non-functional

- **NFR-GW01** Redis rate limit: 100 req/min per user; 10 req/min per IP on `/auth/login`. 429 with `Retry-After`.
- **NFR-GW02** 5s timeout per upstream and a circuit breaker per service (503 when open).
- **NFR-GW03** The only service with a published port.
- **NFR-GW04** Helmet, restricted CORS, 1 MB maximum payload.
- **NFR-GW05** Proxy overhead p95 < 20 ms.

---

## 2. Identity

### Functional

- **FR-ID01** Customer registration (name, email, CPF, password). Unique email and CPF; CPF as a Value Object.
- **FR-ID02** Password with at least 8 characters, a letter and a digit.
- **FR-ID03** Login returns an access token (15 min) and a refresh token (7 days).
- **FR-ID04** Refresh with rotation: each use issues a new pair and invalidates the previous one.
- **FR-ID05** Reusing an already-used refresh token revokes the whole token family of the session.
- **FR-ID06** Logout from the current session and from all sessions.
- **FR-ID07** Roles `CUSTOMER`, `MERCHANT`, `ADMIN`. Public registration only creates `CUSTOMER`. First admin via seed.
- **FR-ID08** Admin creates a merchant linked to a `storeId`. **[P2]**
- **FR-ID09** `GET /me`.
- **FR-ID10** `/.well-known/jwks.json`.
- **FR-ID11** 15-minute lockout after 5 failed logins.
- **FR-ID12** Publishes `UserRegistered`.
- **FR-ID13** Sign in with Google (OAuth2 Authorization Code + PKCE). **[P2]**

### Non-functional

- **NFR-ID01** argon2id.
- **NFR-ID02** Refresh tokens stored only as hashes, in Redis, with TTL.
- **NFR-ID03** RSA keys generated during setup (not versioned), with `kid`.
- **NFR-ID04** Generic login error.
- **NFR-ID05** Login p95 < 300 ms.

---

## 3. Purchases

The registry of participating stores lives in this service (see ADR 0004). The other services keep a local copy through events.

### Functional — stores

- **FR-PU01** Admin creates, edits and deactivates stores: name, CNPJ (Value Object) and category.
- **FR-PU02** Publishes `StoreRegistered` and `StoreUpdated`.

### Functional — purchases

- **FR-PU03** The customer submits the access key (44 digits). Format and check digit are validated synchronously. Response **202** with status `PENDING`.
- **FR-PU04** The SEFAZ lookup is asynchronous, through a queue.
- **FR-PU05** Automatic approval: the invoice exists, the CNPJ belongs to an active store, it was issued at most 30 days ago and, if the invoice carries a CPF, it matches the customer's.
- **FR-PU06** Rejection with a reason: issued more than 30 days ago, mismatched CPF, or invoice not found as described in FR-PU08b.
- **FR-PU07** Unregistered CNPJ → `UNDER_REVIEW`.
- **FR-PU08** Technical failure at SEFAZ (timeout or 5xx) after the immediate retries → `VALIDATION_DELAYED`, with automatic reprocessing every 15 min for up to 48h. Once that window expires, the message goes to the DLQ and the submission moves to `UNDER_REVIEW`.
- **FR-PU08b** Invoice not found, issued less than 24h ago → `VALIDATION_DELAYED` (possibly issued in contingency mode). Issued more than 24h ago → `REJECTED`. The rule is re-evaluated on every reprocessing: an invoice still not found 24h after issuance is rejected.
- **FR-PU09** Admin lists `UNDER_REVIEW` submissions and approves or rejects them with a mandatory reason; who and when are recorded.
- **FR-PU10** The customer lists their own purchases (paginated, filtered by status) and sees the detail. Another user's purchase → 404.
- **FR-PU11** Resubmitting the same key by the same customer is idempotent: returns **200** with the existing receipt and its current status, without creating a duplicate. A key already registered by another customer → **409 Conflict**.
- **FR-PU12** Limit of 10 invoices per customer per day.
- **FR-PU13** State machine:
  - `PENDING → APPROVED | REJECTED | UNDER_REVIEW | VALIDATION_DELAYED`
  - `VALIDATION_DELAYED → APPROVED | REJECTED | UNDER_REVIEW | VALIDATION_DELAYED`
  - `UNDER_REVIEW → APPROVED | REJECTED`
  - Invalid transitions throw a domain error.
- **FR-PU14** Publishes `PurchaseApproved` (`purchaseId`, `customerId`, `storeId`, `category`, `amountCents`, `approvedAt`) and `PurchaseRejected`.
- **FR-PU15** Admin manually reprocesses messages from the validation DLQ.

### Non-functional

- **NFR-PU01** Validation through `InvoiceValidatorPort`; adapters `HttpFakeSefazValidator` and `InMemoryInvoiceValidator`.
- **NFR-PU02** SEFAZ call with a 3s timeout, 3 immediate retries with backoff, and a circuit breaker.
- **NFR-PU03** Key uniqueness enforced by a `UNIQUE` constraint in the database.
- **NFR-PU04** Submission p95 < 150 ms even with a slow SEFAZ.
- **NFR-PU05** Outbox relay every 1s.
- **NFR-PU06** Reprocessing interval (15 min) and window (48h) configurable through environment variables.

---

## 4. Wallet

### Functional

- **FR-WA01** Creates the wallet when consuming `UserRegistered` (`CUSTOMER`).
- **FR-WA02** When consuming `PurchaseApproved`, credits points using the rule in force at the approval date (default: 1 point per R$ 1, rounded down).
- **FR-WA03** Admin manages rules with a multiplier per category and period.
- **FR-WA04** Each entry records the rule applied.
- **FR-WA05** Immutable ledger (`CREDIT`, `DEBIT`, `REVERSAL`, `ADJUSTMENT`, `EXPIRATION`), referencing its origin.
- **FR-WA06** When consuming `DebitRequested`: debits and publishes `PointsDebited`, or publishes `PointsDebitRejected` for insufficient balance.
- **FR-WA07** When consuming `RedemptionCancelled`, records a `REVERSAL`.
- **FR-WA08** The customer checks balance and statement (cursor, filters by type and period).
- **FR-WA09** Admin views any wallet and makes manual adjustments with a mandatory reason.
- **FR-WA10** FIFO expiration 12 months after the credit, by a daily job. **[P2]**

### Non-functional

- **NFR-WA01** Idempotency through `processed_events` in the same transaction as the entry.
- **NFR-WA02** Concurrent debits never leave a negative balance.
- **NFR-WA03** Non-negative balance enforced in the domain and by a `CHECK` in the database.
- **NFR-WA04** Balance cache in Redis; lookup p95 < 50 ms.

---

## 5. Rewards

### Functional — catalog

- **FR-RW01** Admin manages `PARKING`, `CINEMA` and `STORE_DISCOUNT` rewards, with a points cost, stock, display period and `fundedBy` (`MALL` | `STORE`).
- **FR-RW02** A merchant creates `STORE_DISCOUNT` offers only for their own store, with status `PENDING_APPROVAL`. **[P2]**
- **FR-RW03** The customer lists the active catalog with filters, paginated.
- **FR-RW04** Local copy of stores through `StoreRegistered` / `StoreUpdated`.

### Functional — redemption (saga)

- **FR-RW05** A request reserves stock, sets status `PENDING_DEBIT` and publishes `DebitRequested`.
- **FR-RW06** `PointsDebited` → voucher `ISSUED` (unique code + QR).
- **FR-RW07** `PointsDebitRejected` → releases stock, `FAILED`.
- **FR-RW08** A redemption in `PENDING_DEBIT` for more than 60s → `FAILED` and stock released; a debit that arrives later triggers `RedemptionCancelled`.

### Functional — vouchers

- **FR-RW09** Valid for 30 days, single use.
- **FR-RW10** The customer lists their own vouchers.
- **FR-RW11** Admin validates mall vouchers; a merchant validates only their own store's vouchers **[P2]**.
- **FR-RW12** The merchant reports the sale amount when validating (optional). **[P2]**
- **FR-RW13** Merchant report: issued, used, conversion, amount sold. **[P2]**

### Functional — campaigns **[P2]**

- **FR-RW14** Campaign definition: category, minimum amount, period, limit per customer.
- **FR-RW15** A `PurchaseApproved` consumer issues vouchers automatically.

### Non-functional

- **NFR-RW01** Mongoose discriminators; indexes on `status`, `type`, `storeId`; unique index on the voucher code.
- **NFR-RW02** Mongo as a single-node replica set (transactions).
- **NFR-RW03** Atomic conditional stock decrement.
- **NFR-RW04** `Idempotency-Key` on `POST /redemptions` and a Redis lock per (customer, reward).
- **NFR-RW05** Random, non-sequential voucher codes.

---

## 6. Fake SEFAZ (Express)

### Functional

- **FR-FS01** `GET /nfce/:accessKey` returns CNPJ, issue date, total amount and CPF (optional), or 404.
- **FR-FS02** JSON seed covering the scenarios from FR-PU05 to FR-PU08b.
- **FR-FS03** `POST /_admin/invoices` registers invoices at runtime (simulates a contingency invoice that shows up later).
- **FR-FS04** `npm run generate:invoice-key` generates keys with a valid check digit.

### Non-functional

- **NFR-FS01** Latency and failure rate configurable through environment variables.
- **NFR-FS02** Header `x-fake-scenario: timeout | error | slow` for deterministic failures.
- **NFR-FS03** In-memory state loaded from the seed.
- **NFR-FS04** Reachable through the internal network; port exposed only in the development override.

---

## 7. Assistant (AI) **[P2]**

### Functional

- **FR-AS01** Authenticated chat.
- **FR-AS02** Read-only function calling (balance, statement, purchases, rewards), using the user's own JWT.
- **FR-AS03** RAG over the program rules and FAQ with pgvector, citing the source.
- **FR-AS04** Refuses out-of-scope questions.

### Non-functional

- **NFR-AS01** LLM provider behind a port; fake LLM in tests.
- **NFR-AS02** Disabled by a feature flag by default (the only external dependency, optional).
- **NFR-AS03** `pgvector/pgvector` image.
- **NFR-AS04** Timeout, token limit, per-user rate limit, tool call logging.

---

## 8. Message catalog

| Message                                 | Kind    | Producer  | Consumers            |
| --------------------------------------- | ------- | --------- | -------------------- |
| `UserRegistered`                        | Event   | identity  | wallet               |
| `StoreRegistered` / `StoreUpdated`      | Event   | purchases | rewards, identity    |
| `PurchaseApproved`                      | Event   | purchases | wallet, rewards [P2] |
| `PurchaseRejected`                      | Event   | purchases | —                    |
| `DebitRequested`                        | Command | rewards   | wallet               |
| `PointsDebited` / `PointsDebitRejected` | Event   | wallet    | rewards              |
| `RedemptionCancelled`                   | Event   | rewards   | wallet               |
