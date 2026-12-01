# Implementation plan — Mall Rewards

Requirements reference: [requirements.md](requirements.md).

## Principles

- **Every phase ends in a runnable, tested state.** Nothing is left "to test later".
- **Shared libraries are born when the first service needs them**, not before. Speculative abstraction is rework.
- **Tests ship with the code in the same PR.** A requirement is only done when it has a test with its ID in the name.
- **Every phase produces a README** at `docs/phases/phase-NN-name/README.md` (template at the end of this file).
- **Gitflow:** one `feature/phase-NN-name` branch per phase, PR into `develop`. `main` receives releases at the milestones (end of Phase 4 and Phase 6).

## Prerequisites

- Node.js 26 LTS and npm 11.
- **Docker Desktop with WSL2.** Testcontainers and the compose stack depend on it, so it is blocking from Phase 0 on.
- Git and a GitHub account (Actions and GHCR are free for public repositories).

## Open decisions

| ID  | Decision                                                                                                             | Phase          | Recommendation                                                                                                                                                                                                                                                                                                                                                                                                                |
| --- | -------------------------------------------------------------------------------------------------------------------- | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | **Where does the issue date in FR-PU08b come from?** The access key only carries year and month (YYMM), not the day. | Before Phase 3 | The key carries the emission type (`tpEmis`), which identifies contingency mode, and the QR code of an NFC-e issued in contingency carries the issue day. Accept the QR code content on submission (or the key alone). Rule: not found + contingency + issued < 24h ago → `VALIDATION_DELAYED`; any other "not found" → `REJECTED`. Check the QR layout details against the official NFC-e documentation before implementing. |

---

## Testing strategy against false positives

High coverage proves nothing on its own: a test without a relevant assertion covers 100% of the lines. The rules below exist so that a green test means correct behavior.

### Layers

| Kind        | Suffix           | What it uses                                                                              | Where it runs                               |
| ----------- | ---------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------- |
| Unit        | `*.spec.ts`      | Pure domain; use cases with **fakes** of the ports                                        | Always, fast                                |
| Integration | `*.int-spec.ts`  | **Real** infrastructure via Testcontainers (Postgres, Mongo, Redis, RabbitMQ, fake-sefaz) | Always in CI                                |
| E2E         | `*.e2e-spec.ts`  | Full stack in compose, called through the gateway                                         | CI from Phase 2 on                          |
| Load        | `load/*.js` (k6) | Full stack                                                                                | Manual/nightly, results in the phase README |

### Rules

1. **Every new test must be seen failing** before it passes: write the test first, or break the implementation temporarily and confirm the red.
2. **Mutation testing (Stryker)** on `domain` and `application`, with a minimum score of 80% (85% in the Purchases domain). It is the automatic check of rule 1: if changing the code breaks no test, the test is not testing.
3. **Mock only ports, and only in unit tests.** Integration tests never mock the ORM, the repository, the broker or the module under test.
4. **Fakes share the contract of the real implementation.** The same contract suite runs against `InMemoryXRepository` and `PrismaXRepository`. If the fake diverges from the real one, the suite fails.
5. **Assert observable state**: a row in the database, a message in the queue, a full HTTP response (status + body). `toHaveBeenCalled` is never the only assertion of a test.
6. **Independent proof**: when the system generates something, verify it with a different tool from the one that generated it. E.g. the issued JWT is verified with `jose` directly against the JWKS, not by our own guard; the access key generated by fake-sefaz is validated by the Purchases Value Object (two independent check-digit implementations).
7. **Boundary tests**: every rule with a limit is tested on both sides (23:59 vs 24:00; 7 vs 8 characters; 30 vs 31 days).
8. **Concurrency is tested for real**: `Promise.all` with N requests against the real database, asserting the exact result (e.g. exactly 1 of 2 simultaneous submissions of the same key receives 202).
9. **No `sleep`.** Eventual consistency is checked with `eventually(fn, { timeoutMs })`, which polls and fails showing the last error.
10. **Determinism**: `Clock` and `IdGenerator` injected; fake-sefaz scenarios forced by header; faker with a fixed seed; Jest with `--randomize` in CI to detect order dependency.
11. **Isolation**: clean database between tests; no test depends on data left by another.
12. **Lint prevents empty or disabled tests** (`eslint-plugin-jest`): `expect-expect`, `no-disabled-tests`, `no-focused-tests`, `no-conditional-expect`, `valid-expect`, `no-standalone-expect`. `--passWithNoTests` is forbidden.
13. **Message contracts**: every produced event is validated against the Zod schema in `libs/contracts`; consumers are tested with fixtures generated from the same schema, including invalid messages (they must go to the DLQ without taking the consumer down).
14. **Traceability**: `npm run req:check` reads the IDs declared in the README of every finished phase and fails if any of them has no test with the ID in its name. Runs in CI.

---

## Phase 0 — Monorepo foundation

**Goal:** a repository ready to receive services, with quality enforced from the first commit.

**Deliverables**

- `git init`, `main` and `develop` branches, `.gitignore`, `.editorconfig`, `.nvmrc`.
- npm workspaces (`apps/*`, `libs/*`), `tsconfig.base.json` with `strict`.
- ESLint (flat config, typescript-eslint, eslint-plugin-jest, `import/no-extraneous-dependencies`) and Prettier.
- Base Jest with `@swc/jest`, projects split by suffix (`test:unit`, `test:int`, `test:e2e`).
- Stryker configured.
- Husky + lint-staged + commitlint (Conventional Commits).
- `docker-compose.yml` with infrastructure only: Postgres (one database per service via an init script), single-node Mongo replica set, Redis, RabbitMQ with management UI.
- `libs/testing`: `eventually`, `FixedClock`, `SequentialIdGenerator`, Testcontainers starters.
- `scripts/requirements` (`npm run req:check`).
- `npm run setup`: starts compose and waits for the healthchecks.
- GitHub Actions: lint → typecheck → unit → integration (Docker on the runner).
- ADRs: microservices and trade-offs, monorepo with npm workspaces, database per service and polyglot persistence, stores in Purchases.
- `CLAUDE.md` with the conventions.

**Tests**

- `eventually`: resolves when the condition passes; fails on timeout with the last error.
- `FixedClock`: deterministic time advance.
- `req:check`: detects a declared ID without a test (test with a README fixture).
- One-off, documented check: a deliberately broken test makes CI fail (then reverted). Proves the gate works.

**Done when:** `npm install && npm run setup` brings up the infrastructure with green healthchecks; CI green; lint blocks `.only` and `.skip`.

---

## Phase 1 — Identity + cross-cutting libraries

**Scope:** FR-ID01–07, FR-ID09–11 · NFR-ID01–05 · NFR-G01, G05, G06, G10–G15, G18, G20, G21.

**Libraries created here**

- `libs/config`: env reading with Zod, fail fast.
- `libs/logger`: Pino, `correlationId` via AsyncLocalStorage, redaction of sensitive fields and CPF masking.
- `libs/http`: RFC 7807 filter, `ValidationPipe` with whitelist, health module.
- `libs/auth`: JWT guard via JWKS (RS256), roles guard, `@CurrentUser` decorator.

**Identity**

- Domain: `User`, `Email`, `Cpf`, `PasswordPolicy`, `Role`, `Session` (refresh token family).
- Application: `RegisterCustomer`, `Login`, `RefreshSession`, `Logout`, `LogoutAll`, `GetMe`.
- Infra: Prisma/Postgres, refresh token store in Redis, argon2id hasher, RSA signer, controllers, JWKS endpoint.
- The setup script generates the RSA key pair; the seed creates the admin.

**Tests**

- Unit: CPF (valid, invalid, all digits equal, with and without mask); password policy at the boundary (7 vs 8, no digit, no letter); lockout on the 5th failure and release after 15 min with `FixedClock`.
- Contract: a single suite for `InMemoryUserRepository` and `PrismaUserRepository`.
- Integration:
  - the stored password is an argon2id hash and does not contain the original password;
  - an old refresh token is rejected after rotation;
  - refresh reuse revokes the family: the token obtained in the rotation also stops working;
  - Redis does not contain the token in plain text (reading the keys directly);
  - two simultaneous registrations with the same email: exactly one 201 and one 409.
- `libs/auth`: rejects a token signed with another key, expired, with `alg: none` and with an unknown `kid`.
- E2E (Nest app + containers): register → login → `/me`; the token is verified with `jose` directly against the JWKS.
- Logs: Pino output captured; password and tokens absent, CPF masked.

---

## Phase 2 — Gateway

**Scope:** FR-GW01–04 · NFR-GW01–04 · NFR-G24. (The BFF and the aggregated `/docs` wait for Phase 7, when there are services to aggregate.)

**Deliverables**

- Prefix proxy, public/protected routes, JWT validation, correlation ID, Redis rate limit, timeout, circuit breaker, Helmet, CORS, payload limit.
- Multi-stage Dockerfiles for `identity` and `gateway`; both join compose, only the gateway with a published port.
- E2E pipeline: `docker compose up` + tests through the gateway.

**Tests**

- Integration with a test upstream (a real HTTP server inside the test):
  - the upstream receives `X-Correlation-Id` and `Authorization`;
  - slow upstream → 504 within the timeout;
  - after N failures the circuit opens: new requests get 503 **and the upstream counter does not increase**;
  - 11th login attempt within the minute → 429 with `Retry-After`;
  - **two gateway instances** sharing Redis add up to the same limit (proves the rate limit is distributed);
  - 1 MB + 1 byte payload → 413.
- CI script: containers run as a non-root user (`id -u` ≠ 0).
- E2E: register and login through the gateway; internal service unreachable from outside compose.

**Parallelism:** Phase 2 and Phase 3 are independent after Phase 1.

---

## Phase 3 — Purchases domain + Fake SEFAZ

**Precondition:** D1 decided.

**Scope:** FR-PU03 (synchronous validation), FR-PU05–08b and FR-PU13 at the domain level · FR-FS01–04 · NFR-FS01–04 · NFR-PU01, PU02.

**Deliverables**

- Domain: Value Objects `InvoiceKey` (44 digits, modulo 11, extraction of state code, YYMM, CNPJ, model, `tpEmis`), `Cnpj`, `Money`; `Purchase` aggregate with the state machine; `ValidationPolicy` domain service, which decides the outcome from the SEFAZ response, the `Clock` and the 24h, 30-day and 48h rules.
- `apps/fake-sefaz` (Express): seed with every scenario, `x-fake-scenario` header, latency and failure by env, `POST /_admin/invoices`, `GET /_admin/stats` (count of requests received), key generator.
- `HttpFakeSefazValidator` adapter with timeout, retries and circuit breaker.

**Tests**

- Property-based (fast-check): every valid generated key passes; **any change to a single digit** is rejected.
- Keys from the fake-sefaz generator are accepted by `InvoiceKey` (independent implementations).
- State machine: the **complete** transition matrix, valid and invalid.
- `ValidationPolicy` at the boundaries: exactly 30 days vs 30 days + 1 ms; 24h; 48h; missing vs mismatched CPF; unknown CNPJ.
- Adapter integration against the real fake-sefaz: 200, 404, 5xx and timeout. **`/_admin/stats` confirms exactly 3 attempts** before giving up; with the circuit open, zero requests reach the fake.
- Stryker on the Purchases domain with a score ≥ 85%.

---

## Phase 4 — Messaging + full Purchases + UserRegistered

**Scope:** FR-PU01–04, FR-PU08–12, FR-PU14–15, FR-ID12 · NFR-G03, G07–G09 · NFR-PU03–06.

**Libraries created here**

- `libs/contracts`: envelope (`eventId`, `eventType`, `eventVersion`, `occurredAt`, `correlationId`, `payload`) and Zod schemas for every message.
- `libs/messaging`: connection with reconnection, topology declared in code (exchanges, queues, TTL delay queue, DLQ), publisher with **publisher confirms**, base consumer (schema validation, idempotency, immediate retry, post-retry policy: delay or DLQ), outbox for Prisma and relay.

**Purchases**

- Store CRUD (admin) with `StoreRegistered`/`StoreUpdated`.
- Key submission: 202 (new), 200 (same key from the same customer), 409 (key from another customer), 422 (invalid key), 429 (daily limit).
- Validation worker; delay queue (configurable TTL) for `VALIDATION_DELAYED`; at the end of the window, DLQ + `UNDER_REVIEW`.
- Admin review queue, DLQ reprocessing, listing and detail of the customer's own purchases.
- Events through the outbox.

**Identity:** `UserRegistered` through the outbox in the same transaction as the registration.

**Tests**

- Outbox:
  - forced failure after the insert, inside the transaction → neither the purchase nor the outbox row exists;
  - broker stopped (container paused) → rows stay pending; broker back → message delivered and row marked;
  - the relay does **not** mark as published a message without broker confirmation.
- Consumer: the same message twice produces a single effect; a message outside the schema goes to the DLQ and the consumer keeps processing the next ones.
- Contract: every published event passes the `libs/contracts` schema.
- FR-PU11: resubmission by the same customer → 200 with the same ID and a single row in the database; another customer → 409; simultaneous submission by two customers → exactly one 202 and one 409.
- NFR-PU04: with fake-sefaz at 5s latency, the submission responds in under 1s (proves the decoupling without relying on a fragile p95 measurement).
- FR-PU08 (1s interval and 4s window in the test):
  - SEFAZ fails 3x → `VALIDATION_DELAYED`; SEFAZ comes back → `APPROVED`;
  - SEFAZ never comes back → message in the DLQ (read from the broker) and status `UNDER_REVIEW`.
- FR-PU08b (`FixedClock` injected into the module): not found + issued < 24h ago → `VALIDATION_DELAYED`; invoice registered in the fake via `/_admin/invoices` → `APPROVED` on the next cycle; with the clock moved past 24h and the invoice still missing → `REJECTED`.
- Authorization: customer on an admin route → 403; another customer's purchase → 404.
- E2E through the gateway: register → login → submit → `eventually` `APPROVED`.

**Milestone:** release `v0.1.0` on `main`.

---

## Phase 5 — Wallet

**Scope:** FR-WA01–09 · NFR-WA01–04.

**Deliverables:** consumers for `UserRegistered`, `PurchaseApproved`, `DebitRequested` and `RedemptionCancelled`; ledger; earning rules (admin); cached balance; cursor-based statement; manual adjustment; `PointsDebited`/`PointsDebitRejected` through the outbox.

**Tests**

- Idempotency: the same `PurchaseApproved` published twice produces one entry. Failure injected **after the commit and before the ack** → message redelivered → still a single entry.
- Concurrency: balance 100, 10 simultaneous debits of 20 → exactly 5 successes, 5 rejections, final balance 0.
- Database `CHECK`: a direct SQL `INSERT`/`UPDATE` that would leave a negative balance fails (proves the database defense, independent of the domain).
- Immutability: a trigger prevents `UPDATE`/`DELETE` on the ledger; the test runs the SQL directly and expects an error.
- Rules: start and end of the campaign period; rounding (R$ 9.99 → 9 points); the applied rule is recorded on the entry.
- Cache: balance read (cached) → credit → new read reflects the credit.
- E2E: invoice submission → `eventually` expected balance.

---

## Phase 6 — Rewards

**Scope:** FR-RW01, FR-RW03–11 (validation by the admin) · NFR-RW01–05.

**Deliverables:** catalog with discriminators; local copy of stores; redemption saga; timeout job; vouchers; validation by the admin; outbox for Mongo.

**Tests**

- Stock 3, 10 simultaneous redemptions → exactly 3 issued; final stock 0.
- Same `Idempotency-Key` on two simultaneous requests → one redemption; both responses have the same ID.
- Insufficient balance → `FAILED` and stock restored (value read from the database).
- Timeout (60s → 2s in the test): wallet consumer paused → `FAILED` and stock restored; wallet comes back and debits → `RedemptionCancelled` → `REVERSAL` entry and balance restored.
- Voucher: second use → 409; expired (`FixedClock`) → 422.
- `PARKING` reward without hours → rejected by the schema.
- E2E of the full saga through the gateway.

**Milestone:** complete MVP, release `v1.0.0` on `main`.

---

## Phase 7 — Observability, BFF and hardening

**Scope:** FR-GW05–07 · NFR-G16, G17, G19 · NFR-GW05, ID05, PU04, WA04 (measured with k6).

**Deliverables:** OpenTelemetry (HTTP + propagation in AMQP headers) with Jaeger; Prometheus + Grafana with dashboards provisioned as code; business metrics (validations by outcome, queue depth); BFF `/api/me/home`; aggregated `/docs`; k6 scripts.

**Tests**

- Trace: invoice submission → the Jaeger API returns a single trace with spans from the gateway, purchases and the wallet consumer.
- BFF: wallet container stopped → `/me/home` returns 200 with the balance section flagged as unavailable.
- Graceful shutdown: SIGTERM during a slow request → the request completes and the process exits in under 10s.
- k6: p95 results recorded in the phase README.

---

## Phase 8 — [P2] features

**Scope:** FR-ID08, FR-ID13, FR-RW02, FR-RW11–15, FR-WA10.

**Highlights**

- Merchant role with **IDOR** tests: a merchant of store A trying to create an offer, validate a voucher or see a report of store B → 403/404 on every route.
- Campaigns as a **new consumer** of `PurchaseApproved`, with no change to Purchases (the PR diff proves it).
- OAuth2 with Google tested against a local OIDC provider in a container (e.g. `mock-oauth2-server`), keeping the setup free of external accounts.

---

## Phase 9 — Assistant (AI) [P2]

**Scope:** FR-AS01–04 · NFR-AS01–04.

**Highlights**

- Tools that call the services with the user's JWT: a test guarantees that customer A's assistant never gets customer B's data.
- RAG with pgvector; retrieval tests with questions and expected passages.
- Deterministic fake LLM in tests; real provider only behind a feature flag.

---

## Definition of done (every phase)

- [ ] Every ID in scope has at least one test with the ID in its name (`npm run req:check` green).
- [ ] Unit, integration and E2E green locally and in CI; coverage and mutation score above the minimum.
- [ ] Every new test was seen failing at least once.
- [ ] No unnecessary comments; clean lint.
- [ ] An ADR for every relevant decision made in the phase.
- [ ] `docs/phases/phase-NN-name/README.md` written.
- [ ] PR from `feature/phase-NN-name` into `develop` with green CI.

## Phase README template

```markdown
# Phase NN — Name

## What was implemented

## Requirements covered

| ID | Test(s) |

## Technical decisions

(links to ADRs)

## How to run and test

## Measured results

(coverage, mutation score, k6 when available)

## Known limitations and next steps
```
