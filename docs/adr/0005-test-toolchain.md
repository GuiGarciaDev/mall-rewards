# ADR 0005 — Test toolchain

- **Status:** accepted
- **Date:** 2026-12-01

## Context

The project requires tests that ship with the code and do not produce false positives. Line coverage is not enough: a test without a relevant assertion covers 100% of the lines.

## Decision

- **Jest + SWC:** Jest for its maturity and NestJS integration; SWC (`@swc/jest`) to transpile TypeScript quickly with decorator support.
- **Three layers split by suffix:** `*.spec.ts` (unit), `*.int-spec.ts` (integration) and `*.e2e-spec.ts` (full stack), each with its own configuration.
- **Testcontainers** for integration: real PostgreSQL, MongoDB, Redis and RabbitMQ, using the same images as `docker-compose.yml`. A test guarantees the versions do not drift apart.
- **Stryker** for mutation testing, with a minimum score of 80%. It is the automatic check that the tests detect behavior changes.
- **Random order** (`randomize: true`) to reveal dependencies between tests.
- **Lint rules** that block disabled tests, focused tests, tests without assertions, conditional assertions and async assertions without `await`. These rules are tested against fixtures that violate them on purpose.
- **`req:check`**: the requirement IDs declared in each phase README must appear in the title of some test. Extraction uses the TypeScript AST, so text inside strings or comments does not count as coverage.

## Detail: `--experimental-vm-modules`

The MongoDB 7 driver loads its operating system adapter with a dynamic `import()`. The Jest sandbox blocks `import()` without the `--experimental-vm-modules` flag; the driver swallows the error and sends the handshake without metadata, which the server rejects (`Missing required sub-document 'driver'`).

The test scripts run Jest with that flag. The alternative, injecting `runtimeAdapters` into the client, would require production code that exists only because of the test environment.

## Detail: static mutants and mutation scope

_Added 2026-12-06, when the full run outgrew CI._

A static mutant changes code that runs only when its module loads: a regex constant, the route table, a time limit declared at the top of a file. Per-test coverage cannot tell which tests reach it, so Stryker runs the whole suite for each one. At the end of Phase 5 they were 500 of 3693 mutants and, by Stryker's estimate, 92% of the run time; on a GitHub runner (one checker, one test runner) the full run passed 90 minutes.

- **`npm run test:mutation` skips static mutants** (`--ignoreStatic`). Pull requests and pushes to `develop` use it. Without them and without the in-memory adapters below, the full run is 3313 mutants, scores 89.21% and took 35 minutes locally with one checker and one test runner.
- **`npm run test:mutation:full` includes them** and runs on every push to `main`, the release gate. The constants they cover carry rules (the CPF, CNPJ and email patterns, the public routes, the 30-day window), so they are still measured before each release, only not on every change.
- **The in-memory adapters of Purchases and Wallet are not mutated.** They exist only for the unit tests, and the contract suites shared with the Postgres adapters check them. The gateway's in-memory rate limit counter and revocation store stay: they run in production when Redis is down.

Rejected: splitting the run across parallel jobs. It shortens the wall time but not the billed minutes, and the private repository's minutes are limited.

## Consequences

- Integration tests need Docker locally and in CI.
- `npm run test:mutation` runs without incremental mode: Stryker's cache showed stale results after test changes. CI uses it only to skip unchanged mutants on pull requests, and every push rebuilds the baseline with `--force`.
- A test that stops covering a static mutant is only reported when the change reaches `main`.
