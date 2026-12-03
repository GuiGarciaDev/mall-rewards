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

## Security hardening plan

The project runs only locally, but it is built as if it were going to be deployed. The token review at the end of Phase 2 found these risks; each one has an owner phase below.

| #   | Risk                                                                                                       | Action                                                                                                                               | Phase    | IDs                    |
| --- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | -------- | ---------------------- |
| 1   | Behind a proxy every client shares one IP, so one attacker exhausts the login limit for everybody          | Trust `X-Forwarded-For` only from configured proxies                                                                                 | 2A       | NFR-GW06               |
| 2   | No TLS anywhere; every port of the infrastructure is published; migrations run from the host               | Nginx edge proxy with TLS and a coarse per-IP limit, segmented networks, migration jobs, infrastructure ports only in a dev override | 2A       | NFR-G28–30, GW03, GW09 |
| 3   | Without Redis the rate limit disappears, and a Redis that hangs adds 500 ms to every request               | Per-instance in-memory fallback limiter behind a circuit breaker                                                                     | 2A       | NFR-GW07               |
| 3b  | Sessions and rate limit counters share one Redis, so a flood of rate limit keys can evict sessions         | One Redis per service: the gateway's is bounded and evicts by TTL, Identity's never evicts                                           | 2A       | NFR-G31                |
| 4   | One audience for every service                                                                             | Kept on purpose, with the condition that would change it recorded                                                                    | 2A (ADR) | —                      |
| 5   | Whoever reads `.env` can mint tokens, and the key cannot be rotated                                        | Key rotation with active, next and retired keys in the JWKS, rotation script, runbook for rotation and compromise                    | 2B       | NFR-ID06               |
| 6   | A stolen refresh token keeps a session alive while the real user stays away                                | Absolute session lifetime; the user lists and revokes sessions                                                                       | 2B       | NFR-ID07, FR-ID14      |
| 7   | An access token stays valid for up to 15 minutes after logout, reuse detection or logout from all sessions | `sid` claim; Identity publishes revocations; the gateway keeps a denylist fed by those events                                        | 4        | FR-ID15, NFR-GW08      |
| 8   | The FR-ID11 lockout lets anyone lock a victim out by failing five logins on purpose                        | Progressive delay per login email instead of a lockout                                                                               | 2B       | FR-ID11 (revised)      |

---

## Phase 2A — Edge and network hardening

**Scope:** NFR-GW06, NFR-GW07, NFR-GW09 · NFR-G28–31 · NFR-GW03 reworded: no application service publishes a port, only the edge proxy does.

**Deliverables**

- **Edge proxy** (Nginx) in compose: TLS termination, HTTP → HTTPS redirect, HSTS, `X-Forwarded-For` overwritten with the address the edge saw (`$remote_addr`), since it is the first hop under our control; the only container with published ports (`127.0.0.1:8443` and `127.0.0.1:8080` for the redirect).
- **Local certificate authority:** `npm run setup` generates, once, a local CA and a server certificate signed by it for `localhost` and `127.0.0.1`, with openssl in a throwaway Alpine container, under `keys/edge/` (not versioned). The CA's private key is deleted after signing. Nginx mounts the server certificate and key; the CA certificate `keys/edge/ca.crt` is what `curl --cacert` and the E2E tests trust. No test disables certificate verification (`rejectUnauthorized: false`).
- **Coarse edge limit:** Nginx `limit_req` per client IP in a fixed-size shared memory zone (no Redis), answering 429 above a generous rate. It only absorbs floods before they reach the gateway; it does not replace NFR-GW01, because the edge cannot read the JWT (no per-user limit) and each Nginx instance counts on its own.
- **One Redis per service:** `redis-gateway` (rate limit counters) runs with `maxmemory` and `maxmemory-policy volatile-ttl`, so under pressure it evicts the counters closest to expiring; `redis-identity` (refresh token families) runs with `noeviction`, so it rejects writes instead of dropping a session. A flood that fills the rate limit can never evict a session.
- **Trusted proxies** (`GATEWAY_TRUSTED_PROXIES`, CIDR list): the client IP is the rightmost address of `X-Forwarded-For` that is not a trusted proxy; with no trusted proxy configured the socket address is used, as today. The edge network gets a fixed subnet and the edge proxy a fixed address, which is the only one trusted: published ports reach Nginx from the network's gateway address, so trusting the whole subnet would let a client's own header through.
- **Networks:** `edge` (edge proxy, gateway) and `backend` (gateway, services, PostgreSQL, Mongo, the Redis instances, RabbitMQ). The edge proxy cannot reach a service or a database directly. Neither network is `internal` locally, since an internal network cannot publish the development override's ports.
- **Migration jobs:** a `migrate` target in each Dockerfile that has migrations, run as a one-off compose service; the service `depends_on` it with `service_completed_successfully`. The admin seed runs the same way.
- **Development override:** `docker-compose.dev.yml` publishes the infrastructure ports on `127.0.0.1` for host-run services, Testcontainers-free debugging and the Phase 1 E2E; `npm run infra:up` uses it, `npm run setup` does not.
- **Fallback limiter:** an in-memory counter implementing `RateLimitCounter` (the same contract suite as the Redis one), used while a circuit breaker around Redis is open. The breaker reuses `CircuitBreaker` from the gateway domain. Its memory is bounded:
  - each entry expires with its window, and a periodic sweep removes expired windows (expiring at the end of the window loses nothing: the rule is per window);
  - a maximum number of entries; when it is reached, the oldest entry is dropped, so a flood of distinct addresses costs at most a few extra attempts, never the process;
  - IPv6 clients are keyed by their `/64` prefix, since one client usually holds the whole prefix.
- **ADRs:** 0012 for the Nginx edge proxy, local CA and networks; edge limit vs gateway limit; one Redis per service; trusted proxies and the fallback limiter. 0011 for the single audience (risk 4: one first-party client and authorization by role make per-service audiences pure overhead; revisit when a third-party client or a per-service scope appears).

**Tests**

- Unit: client IP resolution at the boundaries (no header; header with only trusted hops; spoofed leftmost entries; IPv4-mapped IPv6 `::ffff:` addresses; malformed entries ignored).
- Integration:
  - from a trusted proxy, two clients with different `X-Forwarded-For` get separate login buckets; from an untrusted address, the same header is ignored and both share the socket IP's bucket;
  - Redis stopped: the 11th login on one instance still gets 429; Redis hanging (container paused): requests answer within 100 ms once the breaker opens, instead of waiting 500 ms each; Redis back: the shared count is used again;
  - fallback counter passes the rate limit counter contract; expired windows are swept; at the entry cap the oldest entry is dropped and the count of the newest is kept; two addresses of the same IPv6 `/64` share a bucket and addresses of different `/64`s do not.
- E2E:
  - HTTPS through the edge proxy with the CA from `keys/edge/ca.crt`; plain HTTP answers a redirect; HSTS present; the gateway receives the client address in `X-Forwarded-For`;
  - a burst above the edge rate gets 429 from Nginx while the gateway's counters in Redis stay below the requests sent (the excess never reached it);
  - NFR-G31: `CONFIG GET maxmemory-policy` reads `volatile-ttl` on `redis-gateway` and `noeviction` on `redis-identity`; after filling `redis-gateway` to its `maxmemory` with rate limit keys, a session created before still refreshes;
  - `docker inspect`: only the edge proxy has host port bindings; the gateway is on both networks, every other service only on `backend`;
  - from the edge proxy container, the identity service and PostgreSQL do not resolve or do not connect;
  - the migration and seed jobs exit 0 and identity, recreated by the test, starts only after both finished.

**Parallelism:** independent of Phase 2B and Phase 3.

---

## Phase 2B — Sessions and signing keys

**Scope:** NFR-ID06, NFR-ID07, FR-ID14 · FR-ID11 revised (progressive delay instead of the lockout) · the `sid` claim of FR-ID15, which the sessions API needs; Phase 4 delivers the rest of FR-ID15.

**Deliverables**

- **Key rotation:** Identity signs with the active key and publishes it with the next key (`IDENTITY_JWT_NEXT_PRIVATE_KEY`, published before it signs anything, so every verifier already caches it when it turns active) and the retired keys (`IDENTITY_JWT_RETIRED_PUBLIC_KEYS`, a JWKS in base64 with the retirement time). `npm run identity:rotate-key` makes the next key active, generates a new next key and retires the old active key; a retired key is dropped once access token TTL + JWKS cache time have passed, by Identity at runtime and from `.env` by the next rotation. Relying on jose refetching the JWKS on an unknown `kid` alone was rejected: within its 30 s cooldown a verifier would reject the new tokens.
- **Runbooks:** `docs/runbooks/signing-key-rotation.md` (planned rotation) and `docs/runbooks/signing-key-compromise.md` (`--discard-current` drops every key, `revoke-all-sessions.js` ends every session, the gateway restarts to drop its cached JWKS; expected impact: every user signs in again).
- **Absolute session lifetime:** each family records when the session started; a refresh after 30 days fails even if the last refresh token is still valid, and the Redis TTL never goes past that limit.
- **Sessions API:** `GET /auth/sessions` (id, created at, last used at, user agent, current session flag) and `DELETE /auth/sessions/{id}`, only for the caller's own sessions. Session metadata lives in the family hash and expires with it. The session id is separate from the refresh token family id and travels in the access token as `sid`, which tells the current session apart.
- **Progressive login delay** (FR-ID11 revised, risk 8): replaces the lockout. Per login email, whether or not it has an account: three failures are free, then the next attempt waits 1 s, 2 s, 4 s … up to 60 s; an attempt during the wait gets 429 with `Retry-After` without the password being checked; a success clears the count; it is forgotten 15 minutes after the last attempt. Each attempt is counted in Redis before the password check, with a compare-and-swap, so simultaneous attempts cannot share one open slot.
- **ADR:** 0013, the rotation procedure, the session lifetime and API, the progressive delay, and why refresh token binding (DPoP) was not adopted: it needs client-side key management that no client of this project has.

**Decided:** the candidate per-account throttling was adopted as the progressive delay above, keyed by login email rather than account so it does not reveal which emails exist (NFR-ID04).

**Tests**

- Unit: absolute lifetime at the boundary (30 days − 1 ms vs 30 days); the refresh TTL is the smaller of 7 days and the time left in the session.
- Integration:
  - a token signed before the rotation is still accepted by `libs/auth` after it, and rejected once its key is retired;
  - the gateway accepts a token of the pre-published next key without a restart and without fetching the JWKS again;
  - the progressive delay: 3 free failures, 429 with `Retry-After`, the right password after the wait, 10 simultaneous wrong passwords → exactly 3 checked, an email without an account delayed the same way;
  - user A cannot list or revoke a session of user B (404, and B's session still works);
  - a revoked session's refresh token is rejected; the other sessions of the user keep working.
- E2E: rotate the key on the running stack with the script, restart Identity, and both the old and the new token work through the gateway; the compromise command ends every session; the sessions API shows the user agent sent through the edge.

**Parallelism:** independent of Phase 2A and Phase 3.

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

**Scope:** FR-PU01–04, FR-PU08–12, FR-PU14–15, FR-ID12, FR-ID15 · NFR-G03, G07–G09 · NFR-PU03–06 · NFR-GW08.

**Libraries created here**

- `libs/contracts`: envelope (`eventId`, `eventType`, `eventVersion`, `occurredAt`, `correlationId`, `payload`) and Zod schemas for every message.
- `libs/messaging`: connection with reconnection, topology declared in code (exchanges, queues, TTL delay queue, DLQ), publisher with **publisher confirms**, base consumer (schema validation, idempotency, immediate retry, post-retry policy: delay or DLQ), outbox for Prisma and relay.

**Purchases**

- Store CRUD (admin) with `StoreRegistered`/`StoreUpdated`.
- Key submission: 202 (new), 200 (same key from the same customer), 409 (key from another customer), 422 (invalid key), 429 (daily limit).
- Validation worker; delay queue (configurable TTL) for `VALIDATION_DELAYED`; at the end of the window, DLQ + `UNDER_REVIEW`.
- Admin review queue, DLQ reprocessing, listing and detail of the customer's own purchases.
- Events through the outbox.

**Identity:** `UserRegistered` through the outbox in the same transaction as the registration. Access tokens carry `sid` (the session family id); logout, reuse detection and session revocation publish `SessionRevoked`, logout from all sessions publishes `AllSessionsRevoked` (with the revocation time).

**Gateway:** consumes both events into its own Redis denylist: `sid` entries and a per-user "revoked before" time, each with a TTL equal to the access token TTL, since older tokens have expired anyway. A token whose `sid` is denied, or whose `iat` is before the user's revocation time, gets 401. The gateway never reads Identity's Redis keys (NFR-G02). If the denylist cannot be read, the gateway accepts the token: the exposure is bounded by the 15-minute TTL, as before this phase.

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
- NFR-GW08: logout → `eventually` (5 s) the same access token gets 401 at the gateway; logout from all sessions → every token issued before it gets 401, a login made afterwards works; a duplicated or out-of-order revocation event changes nothing.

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
