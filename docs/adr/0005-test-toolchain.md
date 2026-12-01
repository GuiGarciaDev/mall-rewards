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

## Consequences

- Integration tests need Docker locally and in CI.
- Mutation testing runs without incremental mode: Stryker's cache showed stale results after test changes.
