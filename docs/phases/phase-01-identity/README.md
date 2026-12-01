# Phase 01 — Identity and cross-cutting libraries

## What was implemented

### Libraries

- **`@mall/config`**: `loadConfig(schema, env)` validates the environment with Zod and fails fast, listing every invalid variable by name and never its value.
- **`@mall/logger`**: Pino with JSON lines (`level`, `time`, `service`, `message`), the `correlationId` of the current request on every line (AsyncLocalStorage), redaction of passwords, tokens, cookies and keys at any depth, and CPF masking (`***.***.***-25`) in values, messages and errors. Includes a Nest `LoggerService` adapter.
- **`@mall/http`**:
  - RFC 7807 exception filter (`application/problem+json`) with a per-service error mapper; 5xx details are hidden and logged;
  - `ValidationPipe` that rejects unknown fields and reports each invalid field without echoing its value;
  - correlation-id middleware (accepts a well-formed `X-Correlation-Id`, otherwise generates one) and access log, with the body only at `debug` level and the query string never logged;
  - `/health/live` and `/health/ready` with per-dependency checks and a timeout;
  - OpenAPI generated from the controllers and DTOs, served at `/docs` and `/docs/json`.
- **`@mall/auth`**: `JwtVerifier` (RS256 only, issuer, audience, expiry, injected `Clock`), remote or local JWKS, `@Authenticated(...roles)` (JWT guard + roles guard + OpenAPI), `@CurrentUser()`.

### Identity service (`apps/identity`)

- **Domain**: `Email`, `Cpf` (check digits, with or without mask, rejects all-equal digits), `PasswordPolicy`, `Role`, `User` (lockout rules), `RefreshSession` (refresh token family).
- **Application**: `RegisterCustomer`, `Login`, `RefreshUserSession`, `Logout`, `LogoutAll`, `GetMe`, `EnsureAdmin`, with ports for the repository, session store, hashers, token issuer and secret generator.
- **Infra**: Prisma 7 on PostgreSQL (with `CHECK` constraints as a second line of defense), refresh sessions in Redis (compare-and-swap rotation in Lua), argon2id, RS256 signing with `jose`, controllers, JWKS endpoint, health checks.
- **Endpoints**: `POST /auth/register`, `POST /auth/login`, `POST /auth/refresh`, `POST /auth/logout`, `POST /auth/logout-all`, `GET /auth/me`, `GET /.well-known/jwks.json`, `GET /health/live`, `GET /health/ready`, `GET /docs`.
- **`npm run setup`** now also adds new variables from `.env.example` to an existing `.env`, generates the RSA signing key (`keys/identity/jwt-private.pem`, not versioned), applies the migrations and seeds the first admin (idempotent).

## Requirements covered

| ID       | Test(s)                                                                                                                                                                    |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| FR-ID01  | `domain/cpf.spec.ts`, `domain/email.spec.ts`, `application/use-cases.spec.ts`, user repository contract, `test/identity-app.int-spec.ts` (simultaneous registrations), E2E |
| FR-ID02  | `domain/password-policy.spec.ts` (7 vs 8 characters, no digit, no letter), `application/use-cases.spec.ts`, `test/identity-app.int-spec.ts`                                |
| FR-ID03  | `domain/refresh-session.spec.ts`, `infra/jwt/signing-key.spec.ts`, `application/use-cases.spec.ts`, `test/identity-app.int-spec.ts` (15 min and 7 days boundaries), E2E    |
| FR-ID04  | `application/use-cases.spec.ts`, session store contract, `test/identity-app.int-spec.ts` (old refresh token rejected after rotation)                                       |
| FR-ID05  | `application/use-cases.spec.ts`, `redis-refresh-session.store.int-spec.ts` (20 simultaneous rotations), `test/identity-app.int-spec.ts` (reuse revokes the rotated token)  |
| FR-ID06  | `application/use-cases.spec.ts`, session store contract, `test/identity-app.int-spec.ts`                                                                                   |
| FR-ID07  | `domain/role.spec.ts`, `domain/user.spec.ts`, `application/use-cases.spec.ts`, `test/identity-app.int-spec.ts` (seed is idempotent), E2E (seeded admin)                    |
| FR-ID09  | `application/use-cases.spec.ts`, `test/identity-app.int-spec.ts`, E2E                                                                                                      |
| FR-ID10  | `infra/jwt/signing-key.spec.ts`, `test/identity-app.int-spec.ts`, E2E (token verified by `jose` against the served JWKS)                                                   |
| FR-ID11  | `domain/user.spec.ts` (5th failure, 15 min − 1 ms vs 15 min), `application/use-cases.spec.ts`, `test/identity-app.int-spec.ts` (10 simultaneous wrong passwords)           |
| NFR-ID01 | `application/use-cases.spec.ts`, `test/identity-app.int-spec.ts` (hash verified with Node's own `crypto.argon2`)                                                           |
| NFR-ID02 | `domain/refresh-session.spec.ts`, `application/use-cases.spec.ts`, `redis-refresh-session.store.int-spec.ts` (TTL), `test/identity-app.int-spec.ts` (Redis read directly)  |
| NFR-ID03 | `infra/jwt/signing-key.spec.ts` (kid = RFC 7638 thumbprint computed independently), E2E (key generated by setup)                                                           |
| NFR-ID04 | `application/use-cases.spec.ts`, `test/identity-app.int-spec.ts` (same 401 body for every failure)                                                                         |
| NFR-G01  | `tooling/eslint/eslint-rules.int-spec.ts` (the new domain and application layers pass the same lint rules)                                                                 |
| NFR-G05  | `libs/kernel/src/id-generator.spec.ts` (Identity ids come from the injected `IdGenerator`)                                                                                 |
| NFR-G06  | `libs/kernel/src/clock.spec.ts`; every lockout and expiry test runs on `FixedClock`                                                                                        |
| NFR-G10  | `libs/auth/src/jwt-verifier.spec.ts` (other key, unknown kid, `alg: none`, HS256 confusion, expiry boundary), `guards.spec.ts`, `remote-jwks.int-spec.ts`                  |
| NFR-G11  | `libs/http/src/http-app.spec.ts`, `test/identity-app.int-spec.ts` (role cannot be chosen at registration)                                                                  |
| NFR-G12  | `libs/config/src/load-config.spec.ts` (values never in the error)                                                                                                          |
| NFR-G13  | `libs/logger/src/*.spec.ts`, `libs/http/src/http-app.spec.ts`, `test/identity-app.int-spec.ts` (Pino output of a full session captured)                                    |
| NFR-G14  | `libs/config/src/load-config.spec.ts`, `infra/config.spec.ts`, `test/startup.int-spec.ts` (the process exits naming the missing variables)                                 |
| NFR-G15  | `libs/logger/src/create-logger.spec.ts`, `libs/http/src/http-app.spec.ts`, `test/identity-app.int-spec.ts`                                                                 |
| NFR-G18  | `libs/http/src/health.spec.ts`, `test/identity-app.int-spec.ts`, `test/readiness.int-spec.ts` (Redis container stopped → 503)                                              |
| NFR-G20  | `libs/http/src/http-app.spec.ts`, `test/identity-app.int-spec.ts`                                                                                                          |
| NFR-G21  | `libs/http/src/http-app.spec.ts`, `test/identity-app.int-spec.ts` (`/docs/json` lists every route)                                                                         |

Paths without a prefix are under `apps/identity/src/`; `test/` is `apps/identity/test/`. E2E is `apps/identity/test/identity.e2e-spec.ts`.

## Deferred

- **NFR-ID05** (login p95 < 300 ms) is measured with k6 in Phase 7, as the plan states for every latency target.

## Technical decisions

- [ADR 0006 — Service stack: NestJS 11, Prisma 7 and jose](../../adr/0006-service-stack.md)
- [ADR 0007 — Access tokens, refresh token families and JWKS](../../adr/0007-tokens-and-sessions.md)
- [ADR 0008 — Password hashing and account lockout](../../adr/0008-passwords-and-lockout.md)

Smaller decisions:

- Domain validation errors answer `422`; malformed or unknown fields answer `400` (from the `ValidationPipe`).
- The routes live under `/auth` so the gateway (Phase 2) can forward `/api/auth/*` without rewriting paths.
- Supertest types response bodies as `any`, so the `no-unsafe-*` rules are off in test files only. Nest's option bags are classes, so `no-unsafe-class-instance-assignment` is off everywhere; `no-extraneous-class` allows decorated classes (Nest modules).
- The unit coverage threshold excludes `apps/*/src/infra/**`: adapters are covered by the integration tests against real containers. `domain` and `application` have their own 90% threshold.

## How to run and test

```bash
npm install                  # also generates the Prisma client
npm run setup                # infrastructure, signing key, migrations, admin user
npm run build
npm run identity:start       # http://localhost:3001, OpenAPI at http://localhost:3001/docs
npm run test:unit
npm run test:int             # starts its own PostgreSQL and Redis containers
npm run test:e2e             # against the npm run setup stack
npm run test:mutation
npm run req:check
```

The admin credentials are `IDENTITY_ADMIN_EMAIL` and `IDENTITY_ADMIN_PASSWORD` in `.env`.

## Measured results

| Metric            | Result                                              |
| ----------------- | --------------------------------------------------- |
| Unit tests        | 326                                                 |
| Integration tests | 98                                                  |
| E2E tests         | 7                                                   |
| Coverage (unit)   | 96.9% statements · 96.0% branches · 98.9% functions |
| Mutation score    | 85.93% (threshold 80%)                              |

### How the tests were validated against false positives

Besides Stryker, each central guarantee was broken on purpose and the expected test went red:

| Sabotage                                                    | Test that failed                                                                      |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Reused refresh token no longer revokes the family           | `FR-ID05: reusing an old token revokes the family, including the newest token`        |
| Refresh token stored in Redis as-is instead of hashed       | `NFR-ID02: Redis holds only a hash of the refresh token, with a 7-day TTL`            |
| CPF masking removed from the logger                         | `NFR-G13: masks CPFs in field values and in the message…`                             |
| `version` removed from the `UPDATE` (no optimistic locking) | user repository contract: `rejects an update made from a stale version`               |
| Compare-and-swap removed from the Lua rotation script       | `FR-ID05: of 20 simultaneous rotations of the same token, exactly one wins` (+2 more) |

Independent proofs: the argon2id hash is verified with Node's `crypto.argon2` (not the library that produced it); the `kid` is recomputed with `node:crypto` SHA-256 over the RFC 7638 canonical JSON; the E2E verifies the access token with `jose` directly against the JWKS served over HTTP, not with `libs/auth`; the test CPF generator uses a different check-digit formula from the domain.

### Problems found and fixed

- NestJS 12 and jose 6 are ESM-only; see ADR 0006 for why Nest stays on 11 and jose does not.
- Pino applies its default `err` serializer after the custom formatter, which turned already-sanitized errors into `type: "Object"`. The `err` serializer is now the identity function.
- `CHAR(11)` rejects an over-long CPF before the `CHECK` constraint runs; the constraint test uses an 11-character non-digit value to reach it.
- Stryker's Jest workers did not receive `--experimental-vm-modules`, without which Jest cannot `require` the ESM-only `jose`; the dry run failed. `stryker.config.json` now passes the flag through `testRunnerNodeArgs`.
- Spawning `npm` with `shell: true` on Windows triggers a Node deprecation warning (DEP0190); setup now runs npm's CLI through `node` using `npm_execpath`.

## Known limitations and next steps

- Access tokens stay valid until they expire (at most 15 minutes) after logout or reuse detection (ADR 0007).
- Signing key rotation is supported by the JWKS format but not automated.
- The lockout can be triggered by anyone who knows an email (ADR 0008); the per-IP rate limit of Phase 2 mitigates it.
- `UserRegistered` is published in Phase 4 (FR-ID12), together with the outbox.
- **Next phase:** Gateway (Phase 2) and the Dockerfiles for `identity` and `gateway`.
