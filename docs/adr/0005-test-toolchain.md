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

## Detail: where mutation testing runs

_Added 2026-12-06, when the full run outgrew CI._

At the end of Phase 5 the full run was 3693 mutants and passed 90 minutes on a GitHub runner. Two things made it slow:

- **Static mutants.** A static mutant changes code that runs only when its module loads: a regex constant, the route table, a time limit declared at the top of a file. Per-test coverage cannot tell which tests reach it, so Stryker runs the whole suite for each one. They were 500 of the 3693 mutants and, by Stryker's estimate, 92% of the run time.
- **Size.** Without static mutants the run was still 3031 mutants and 43 minutes on a 4-core runner, and every phase adds more.

So the full run left the pull request:

- **Pull requests mutate only the files they change** (`npm run test:mutation:changed`): the mutable files in `git diff <base>...HEAD`, plus the source file of every changed test. Static mutants are skipped. The 80% threshold still breaks the build.
- **The full run, static mutants included** (`npm run test:mutation:full`), is the `mutation.yml` workflow: every night on `develop`, on every push to `main` (the release gate), and on demand. The constants that static mutants cover carry rules (the CPF, CNPJ and email patterns, the public routes, the 30-day window), so they are still measured.
- **`npm run test:mutation`** runs every mutant except the static ones, for a local check before finishing a phase.
- **The in-memory adapters of Purchases, Wallet and Rewards are not mutated.** They exist only for the unit tests, and the contract suites shared with the Postgres and MongoDB adapters check them. The gateway's in-memory rate limit counter and revocation store stay: they run in production when Redis is down.

Rejected:

- **Stryker's incremental mode on pull requests.** A pull request can only read the cache of its own branch and of its base, so a pull request into `main` ran every mutant; and its results were stale after test changes (below).
- **Splitting the full run across parallel jobs.** It shortens the wall time, not the work, and the run is no longer on the pull request's path.

## Consequences

- Integration tests need Docker locally and in CI.
- Mutation testing runs without incremental mode: Stryker's cache showed stale results after test changes.
- A pull request that weakens a test of a file it does not change, or that changes a static mutant's constant, is only reported by the next nightly run.
- GitHub reads schedules from the default branch, so the nightly run starts once `mutation.yml` reaches `main`.
