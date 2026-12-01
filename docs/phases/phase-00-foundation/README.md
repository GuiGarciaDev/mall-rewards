# Phase 00 — Monorepo foundation

## What was implemented

- **Monorepo** with npm workspaces (`apps/*`, `libs/*`), TypeScript 6 in `strict` mode (with `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`) and builds through project references (`npm run build`).
- **`@mall/kernel`**: `Clock` and `IdGenerator` interfaces, with the `SystemClock` and `RandomIdGenerator` (UUID v4) implementations.
- **`@mall/testing`**:
  - `eventually`: polling with a timeout that fails showing the last error (replaces `sleep`);
  - `FixedClock` and `SequentialIdGenerator`, for deterministic tests;
  - `startPostgres`, `startMongo` (replica set), `startRedis` and `startRabbitMq`, on top of Testcontainers.
- **Local infrastructure** (`docker-compose.yml`): PostgreSQL 18, MongoDB 8 (replica set `rs0`), Redis 8 and RabbitMQ 4 with the management UI, all with healthchecks and ports published only on `127.0.0.1`.
- **One database and one user per service** in PostgreSQL (`infra/postgres/init-databases.sh`), with cross access blocked by the database itself.
- **`npm run setup`**: creates `.env` from `.env.example` and brings up the infrastructure, waiting for every healthcheck.
- **Lint** (ESLint 10 + typescript-eslint with type checking):
  - domain and application cannot read the clock (`new Date()`, `Date.now()`) or generate IDs (`randomUUID`) directly;
  - domain and application cannot import frameworks or infrastructure;
  - the domain cannot import the outer layers;
  - tests cannot be focused, disabled, without assertions, with conditional assertions or with async assertions without `await`;
  - each workspace must declare its own dependencies.
- **Jest** in three layers (`test:unit`, `test:int`, `test:e2e`), random order, `.ts` resolved before `.js`.
- **Stryker** (mutation testing) with a minimum score of 80%.
- **`npm run req:check`**: fails if a requirement declared in a phase README does not appear in the title of any test.
- **Husky + lint-staged + commitlint** (Conventional Commits).
- **GitHub Actions**: quality (commits, format, lint, types, build, unit tests with coverage, `req:check`, `npm audit`), integration, E2E and mutation, in separate jobs.
- **ADRs** 0001 to 0005 in `docs/adr/`.

## Requirements covered

In this phase, coverage is foundational: the infrastructure and the rules the services will follow.

| ID      | Test(s)                                                                                   |
| ------- | ----------------------------------------------------------------------------------------- |
| NFR-G01 | `tooling/eslint/eslint-rules.int-spec.ts` (layers protected by lint)                      |
| NFR-G02 | `infra/postgres/init-databases.int-spec.ts` (each service only accesses its own database) |
| NFR-G05 | `libs/kernel/src/id-generator.spec.ts`                                                    |
| NFR-G06 | `libs/kernel/src/clock.spec.ts`, `tooling/eslint/eslint-rules.int-spec.ts`                |
| NFR-G25 | `infra/compose.e2e-spec.ts` (the `npm run setup` stack with the `.env` credentials)       |
| NFR-G26 | `tooling/eslint/eslint-rules.int-spec.ts`, `tooling/commitlint/commitlint.int-spec.ts`    |

## Configured without a named test

Verified by the CI run itself: **NFR-G22** (coverage and mutation thresholds) and **NFR-G27** (pipeline; publishing images to GHCR comes in Phase 2, with the first Dockerfiles).

## Technical decisions

- [ADR 0001 — Microservices](../../adr/0001-microservices.md)
- [ADR 0002 — Monorepo with npm workspaces](../../adr/0002-monorepo-npm-workspaces.md)
- [ADR 0003 — Database per service and polyglot persistence](../../adr/0003-database-per-service.md)
- [ADR 0004 — Store registry in Purchases](../../adr/0004-stores-in-purchases.md)
- [ADR 0005 — Test toolchain](../../adr/0005-test-toolchain.md), including why Jest runs with `--experimental-vm-modules`

## How to run and test

Prerequisites: Node.js 26, npm 11 and Docker.

```bash
npm install
npm run setup          # creates .env and brings up the infrastructure
npm run test:unit      # unit
npm run test:int       # integration (starts its own containers via Testcontainers)
npm run test:e2e       # against the npm run setup infrastructure
npm run test:mutation  # mutation testing; report at reports/mutation/index.html
npm run req:check      # requirement → test traceability
npm run infra:down     # tears the infrastructure down
```

RabbitMQ management UI: http://localhost:15672 (credentials in `.env`).

## Measured results

| Metric            | Result                                             |
| ----------------- | -------------------------------------------------- |
| Unit tests        | 49                                                 |
| Integration tests | 32                                                 |
| E2E tests         | 4                                                  |
| Coverage (unit)   | 97.8% statements · 100% branches · 90.9% functions |
| Mutation score    | 96.4% (4 surviving mutants, all equivalent)        |

### How the tests were validated against false positives

- **Lint rules:** with the rules turned off in `eslint.config.mjs` and `commitlint.config.js`, 14 of the 18 tooling tests failed, including every rejection test. With the configuration restored, all of them passed again.
- **Mutation testing** exposed weak tests, which were strengthened: anchors of the section heading regex, `describe` titles, IDs after `${}` in template literals, error messages and the retry frequency of `eventually`.
- **`req:check`** uses the TypeScript AST: an `it('FR-…')` written inside a string does not count as coverage (there is a test for that).
- **Local gate:** a deliberately broken test made `npm run test:unit` exit with code 1; once removed, it went back to 0.

### Problems found and fixed

- The MongoDB 7 driver failed inside Jest with `Missing required sub-document 'driver'`. Cause: a dynamic `import()` blocked by the Jest sandbox, with the error swallowed by the driver. Fix: Jest with `--experimental-vm-modules` (ADR 0005).
- ioredis 6 sends `HELLO` on connect, and without a password the connection drops; the Redis authentication test was flaky. Fix: check the server with a raw TCP socket (`PING` → `-NOAUTH`).
- The Mongo healthcheck passed before a primary existed. It now only becomes healthy with `isWritablePrimary`.
- Stryker's incremental cache showed stale results after test changes. Incremental mode was turned off.
- `.js` artifacts from an old build in `libs/kernel/src` could be loaded by Jest instead of the `.ts` files. The artifacts were removed and Jest now resolves `.ts` first.

## Known limitations and next steps

- The check that CI blocks a PR with a broken test will happen on the first PR on GitHub (it has already been proven locally).
- Local MongoDB runs without authentication (a replica set with authentication requires a keyfile); the port is only published on `127.0.0.1`.
- **Next phase:** Identity and the `config`, `logger`, `http` and `auth` libraries.
