<div align="center">

# Mall Rewards

**A loyalty and cashback platform for shopping malls, built as event-driven NestJS microservices.**

Customers submit the invoice of a purchase, earn points, and redeem them for parking, cinema tickets and store discounts.

[![CI](https://github.com/GuiGarciaDev/mall-rewards/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/GuiGarciaDev/mall-rewards/actions/workflows/ci.yml)
[![Mutation tests](https://github.com/GuiGarciaDev/mall-rewards/actions/workflows/mutation.yml/badge.svg?branch=main)](https://github.com/GuiGarciaDev/mall-rewards/actions/workflows/mutation.yml)
[![Release](https://img.shields.io/github/v/tag/GuiGarciaDev/mall-rewards?label=release&color=388bfd)](https://github.com/GuiGarciaDev/mall-rewards/tags)
![Node.js 26](https://img.shields.io/badge/Node.js-26-5fa04e?logo=nodedotjs&logoColor=white)
![TypeScript 6](https://img.shields.io/badge/TypeScript-6-3178c6?logo=typescript&logoColor=white)
![NestJS 11](https://img.shields.io/badge/NestJS-11-e0234e?logo=nestjs&logoColor=white)
[![License: MIT](https://img.shields.io/badge/license-MIT-lightgrey)](LICENSE)

[Overview](#overview) · [Architecture](#architecture) · [Quality](#quality-and-testing) · [Observability](#observability) · [Performance](#performance) · [Getting started](#getting-started) · [Documentation](#documentation)

</div>

<p align="center">
  <img src="docs/assets/architecture.svg" alt="Animated architecture: a purchase goes from the customer through the edge, the gateway and Purchases, is validated with SEFAZ, and becomes points in the Wallet through RabbitMQ; a redemption then debits the points and issues a voucher" width="100%">
</p>

## Overview

In Brazil every retail purchase comes with an electronic invoice (NFC-e) whose 44-digit access key is printed on the receipt and encoded in its QR code. Mall Rewards turns that key into loyalty points:

1. **Submit.** The customer sends the access key, or the QR code content, of a purchase at a mall store.
2. **Validate.** A worker checks the invoice against SEFAZ, the tax authority's service (simulated here), and applies the mall's rules: a registered store, a recent purchase, a daily limit, the customer's CPF.
3. **Earn.** The approved purchase becomes points in the customer's wallet, under the earning rule of the store's category.
4. **Redeem.** The customer exchanges points for a reward and gets a voucher with a QR code, validated once at the counter.

> [!NOTE]
> This is a portfolio project. It runs entirely on your machine with Docker, needs no external account, and is not deployed anywhere. It is built as if it were going to production: TLS at the edge, segmented networks, migrations as jobs, key rotation runbooks, traces, metrics and alerts.

### Highlights

<table>
<tr>
<td width="50%" valign="top">

**Event-driven core**<br>
Services talk through RabbitMQ with a transactional outbox, idempotent consumers, retries with backoff and jitter, delay queues and dead-letter queues. A redemption is a saga with a timeout and compensation.

</td>
<td width="50%" valign="top">

**Security in depth**<br>
Nginx terminates TLS with a local CA; the gateway authenticates RS256 tokens, rate-limits per client and revokes sessions within seconds. Signing keys rotate without downtime; passwords use argon2id.

</td>
</tr>
<tr>
<td valign="top">

**Tested against false positives**<br>
Unit, integration (Testcontainers) and end-to-end tests, a Stryker mutation score gate, and a check that every requirement ID has a test. Every new test is seen failing first.

</td>
<td valign="top">

**Observable**<br>
One OpenTelemetry trace follows a request across services and through the broker. Prometheus scrapes every service, Grafana dashboards and alerts are kept as code.

</td>
</tr>
<tr>
<td valign="top">

**Resilient**<br>
Circuit breakers around every upstream, a customer home that degrades section by section, a rate limiter that survives a Redis outage, and graceful shutdown on SIGTERM.

</td>
<td valign="top">

**Runs as it would ship**<br>
Multi-stage, non-root images with healthchecks; migrations and seeds as one-off jobs; only the edge publishes ports. One command brings the whole stack up.

</td>
</tr>
</table>

## Architecture

Six services, each owning its data, behind a single gateway. Business rules live in each service's domain layer, which imports no framework.

| Service        | Responsibility                                                     | Storage            | Notable patterns                                                     |
| -------------- | ------------------------------------------------------------------ | ------------------ | -------------------------------------------------------------------- |
| **gateway**    | Single entry point, authentication, rate limits, customer home BFF | Redis              | Hand-written proxy, circuit breakers, session denylist fed by events |
| **identity**   | Customers, staff, login, sessions and signing keys                 | PostgreSQL · Redis | JWKS, refresh token families, key rotation, progressive login delay  |
| **purchases**  | Stores, invoice submission, validation and admin review            | PostgreSQL         | Validation worker, delay queue and DLQ, invoice state machine        |
| **wallet**     | Points ledger, balance and earning rules                           | PostgreSQL · Redis | Append-only ledger, cached balance, cursor-paginated statement       |
| **rewards**    | Catalog, redemptions and vouchers                                  | MongoDB · Redis    | Redemption saga, stock reservation, idempotency keys, QR vouchers    |
| **fake-sefaz** | Stand-in for the tax authority, with latency and failures          | In memory          | Deterministic scenarios, injectable faults                           |

### From an invoice to points

```mermaid
sequenceDiagram
    autonumber
    actor C as Customer
    participant G as Gateway
    participant P as Purchases
    participant S as Fake SEFAZ
    participant MQ as RabbitMQ
    participant W as Wallet

    C->>G: POST /api/purchases { invoice }
    G->>P: forward (JWT verified, rate limited)
    P->>P: parse the key, store PENDING, outbox ValidatePurchase
    P-->>C: 202 Accepted
    MQ->>P: ValidatePurchase (worker)
    P->>S: query the invoice (timeout, retries, circuit breaker)
    S-->>P: authorized, total, CPF
    P->>P: apply the rules → APPROVED, outbox PurchaseApproved
    MQ->>W: PurchaseApproved
    W->>W: earning rule in force → ledger credit (idempotent)
```

### The redemption saga

```mermaid
stateDiagram-v2
    direction LR
    [*] --> PENDING_DEBIT: reserve stock
    PENDING_DEBIT --> ISSUED: PointsDebited
    PENDING_DEBIT --> FAILED: rejected or timeout
    FAILED --> FAILED: late debit
    ISSUED --> [*]
    FAILED --> [*]
```

- **Reserve:** one unit of stock is reserved and `DebitRequested` goes to the Wallet through the outbox.
- **Issued:** `PointsDebited` arrives and a voucher with a QR code is issued, valid for 30 days.
- **Failed:** `PointsDebitRejected` (insufficient balance), or no answer within 60 s; the unit goes back to stock.
- **Late debit:** a debit that arrives after the timeout publishes `RedemptionCancelled`, and the Wallet reverses the points.

### Inside a service

Every service follows the same Clean Architecture layout. ESLint rules, which have tests of their own, keep the domain free of frameworks and of the system clock:

```text
apps/<service>/src
├── domain/        entities, value objects and rules; no NestJS, ORM or broker imports
├── application/   use cases and the ports they need (repositories, clock, id generator, publishers)
└── infra/         NestJS controllers, Prisma or Mongoose repositories, RabbitMQ consumers, config
```

Contracts between services are Zod schemas in [`libs/contracts`](libs/contracts), versioned per message. No service reads another service's database: data from another context arrives through events or HTTP.

### Tech stack

| Area          | Choices                                                                                  |
| ------------- | ---------------------------------------------------------------------------------------- |
| Runtime       | Node.js 26, TypeScript 6 (strict, `exactOptionalPropertyTypes`), npm workspaces          |
| Services      | NestJS 11 on Express 5, Zod for config and contracts, class-validator for requests       |
| Data          | PostgreSQL 18 with Prisma 7, MongoDB 8 with Mongoose, Redis 8 (one instance per service) |
| Messaging     | RabbitMQ 4 (topic exchange, delay and dead-letter queues) with amqplib                   |
| Security      | Nginx edge with TLS, `jose` (RS256, JWKS), argon2id, Helmet                              |
| Observability | OpenTelemetry → Jaeger, prom-client → Prometheus, Grafana, Pino JSON logs                |
| Testing       | Jest with SWC, Testcontainers, Supertest, fast-check, Stryker, k6                        |
| Delivery      | Docker multi-stage images, Docker Compose, GitHub Actions, Conventional Commits, Gitflow |

## Quality and testing

The test suite is built to avoid passing for the wrong reasons. The rules, from the [implementation plan](docs/implementation-plan.md#testing-strategy-against-false-positives):

- Mocks only at ports, and only in unit tests; integration tests use real PostgreSQL, MongoDB, Redis and RabbitMQ in containers.
- Assertions check observable state (the database, the queue, the whole response), never a call on its own.
- No `sleep`: asynchronous outcomes are awaited with `eventually`, which fails with the last error it saw.
- Boundaries are tested on both sides; concurrency is tested with real simultaneous requests.
- Every new test is seen failing before it passes, and Stryker checks the tests would catch a changed line.
- A test that covers a requirement starts with its ID, and `npm run req:check` fails when a requirement listed in a phase report has no test.

| Level       | Scope                                                              | Count       |
| ----------- | ------------------------------------------------------------------ | ----------- |
| Unit        | Domain and application layers, libraries, scripts                  | 1,466       |
| Integration | Each service against real infrastructure in Testcontainers         | 378         |
| End to end  | The compose stack through the TLS edge, as a client would reach it | 85          |
| Mutation    | Stryker over domains, use cases and libraries                      | 89.5% score |

These recordings are real runs, played back faster:

<p align="center">
  <img src="docs/assets/terminal-unit.svg" alt="Recording of npm run test:unit" width="49%">
  <img src="docs/assets/terminal-integration.svg" alt="Recording of npm run test:int" width="49%">
</p>
<p align="center">
  <img src="docs/assets/terminal-e2e.svg" alt="Recording of npm run test:e2e" width="49%">
  <img src="docs/assets/terminal-requirements.svg" alt="Recording of npm run req:check" width="49%">
</p>

Pull requests run lint, types, build, the three test levels, the requirement check, `npm audit` and mutation testing of the changed files. The full mutation run, static mutants included, runs nightly on `develop` and on every push to `main`.

## Observability

Every service exports OpenTelemetry traces and Prometheus metrics. The trace context is stored with the outbox row and travels in the AMQP headers, so one trace covers the HTTP request and every consumer of the events it caused, in any service.

<p align="center">
  <img src="docs/assets/trace.svg" alt="Waterfall of one trace: the gateway forwards a registration to Identity, which writes the user and the outbox row in one transaction; the relay publishes UserRegistered, consumed by Wallet and Purchases" width="100%">
</p>

The trace above is a real one, read from Jaeger with the framework's middleware spans left out. The request is answered in under 10 ms; the event leaves on the relay's next poll (every second), and both consumers process it within 3 ms.

<table>
<tr>
<td width="50%"><img src="docs/assets/grafana-services.png" alt="Grafana Services dashboard: request rates, latencies, errors and circuit breakers per service"></td>
<td width="50%"><img src="docs/assets/grafana-business.png" alt="Grafana Business dashboard: invoices submitted, validation outcomes, redemptions and logins"></td>
</tr>
<tr>
<td align="center"><sub>Services: rate, latency and errors per route, gateway overhead, circuit states</sub></td>
<td align="center"><sub>Business: submissions, validation outcomes, redemptions, logins; captured after a k6 run with SEFAZ slowed to 5 s, hence the delayed validations</sub></td>
</tr>
</table>

Prometheus alerts on a service down, an open circuit, a 5xx rate above 5%, gateway overhead above 20 ms, messages in a dead-letter queue and a growing queue backlog ([`infra/prometheus/alerts.yml`](infra/prometheus/alerts.yml)).

## Performance

Latency targets from the requirements, measured with k6 against the compose stack. Every scenario stays under a tenth of its budget; invoice submission stays fast even with SEFAZ answering in 5 seconds, because validation is asynchronous.

<p align="center">
  <img src="docs/assets/load-p95.svg" alt="p95 latency as a share of each target: login 3.6%, balance 2.5%, invoice submission 7.1%, gateway overhead 8.4%" width="100%">
</p>

The figures come from one laptop running every container, so they show how far the targets are, not the capacity of a deployment. Reproduce them with `npm run load`.

## Getting started

**Prerequisites:** Node.js 26, npm 11 and Docker with Compose.

```bash
npm install
npm run setup     # keys, local CA and certificate, then the whole stack
```

`npm run setup` generates the signing key into `.env` and a local CA into `keys/edge/`, builds the images, runs the migration and seed jobs, and starts every service behind the edge proxy.

| What                  | Where                                                             |
| --------------------- | ----------------------------------------------------------------- |
| API, through the edge | `https://127.0.0.1:8443/api/...`                                  |
| Interactive API docs  | `https://127.0.0.1:8443/docs`                                     |
| Grafana               | `https://127.0.0.1:3443` (user `admin`, `GRAFANA_ADMIN_PASSWORD`) |
| Seeded admin          | `IDENTITY_ADMIN_EMAIL` / `IDENTITY_ADMIN_PASSWORD` in `.env`      |

The certificate is issued by the local CA, so point your client at it instead of disabling verification:

```bash
curl --cacert keys/edge/ca.crt https://127.0.0.1:8443/.well-known/jwks.json
```

The gateway serves one OpenAPI document for every service, with Swagger UI at `/docs`:

<p align="center">
  <img src="docs/assets/api-docs.png" alt="Swagger UI of the aggregated Mall Rewards API: the customer home, authentication, purchases, wallet and rewards endpoints" width="85%">
</p>

### Common commands

| Command                        | What it does                                                                     |
| ------------------------------ | -------------------------------------------------------------------------------- |
| `npm run test:unit`            | Unit tests with coverage thresholds                                              |
| `npm run test:int`             | Integration tests against containers started by Testcontainers                   |
| `npm run test:e2e`             | End-to-end tests against the stack from `npm run setup`                          |
| `npm run test:mutation`        | Stryker mutation testing (`:changed` for the files changed on a branch)          |
| `npm run req:check`            | Every requirement in the phase reports has a test                                |
| `npm run load`                 | k6 load scenarios, results in `reports/load/`                                    |
| `npm run generate:invoice-key` | Valid NFC-e access keys for manual testing                                       |
| `npm run identity:rotate-key`  | Rotate the token signing keys ([runbook](docs/runbooks/signing-key-rotation.md)) |
| `npm run infra:up`             | Only the infrastructure, with ports on `127.0.0.1`, to run services on the host  |
| `npm run readme:assets`        | Regenerate the diagrams, recordings, chart and screenshots of this README        |

## Project structure

```text
mall-rewards/
├── apps/            the six services, each with its own Dockerfile
├── libs/            shared building blocks: auth, config, contracts, http, kernel,
│                    logger, messaging, observability, testing (no business rules)
├── infra/           edge proxy, Grafana, Prometheus and Postgres config, stack-level E2E tests
├── load/            k6 scenarios
├── scripts/         setup, key rotation, requirement and mutation tooling, README assets
└── docs/            requirements, implementation plan, ADRs, phase reports, runbooks
```

## Documentation

- [Requirements](docs/requirements.md): functional and non-functional requirements with their IDs.
- [Implementation plan](docs/implementation-plan.md): the phases, the testing strategy and the definition of done.
- [Architecture decision records](docs/adr): 20 ADRs, from the choice of microservices to observability.
- Runbooks: [signing key rotation](docs/runbooks/signing-key-rotation.md) · [compromised signing key](docs/runbooks/signing-key-compromise.md)

<details>
<summary><b>Phase reports</b>: what each phase built, the tests behind each requirement, and the measured results</summary>

| Phase | Report                                                                                                            |
| ----- | ----------------------------------------------------------------------------------------------------------------- |
| 00    | [Monorepo foundation](docs/phases/phase-00-foundation/README.md)                                                  |
| 01    | [Identity and cross-cutting libraries](docs/phases/phase-01-identity/README.md)                                   |
| 02    | [Gateway](docs/phases/phase-02-gateway/README.md)                                                                 |
| 02A   | [Edge and network hardening](docs/phases/phase-02a-edge-hardening/README.md)                                      |
| 02B   | [Sessions and signing keys](docs/phases/phase-02b-sessions-and-keys/README.md)                                    |
| 03    | [Purchases domain and Fake SEFAZ](docs/phases/phase-03-purchases-domain/README.md)                                |
| 04    | [Messaging, the Purchases service and session revocation](docs/phases/phase-04-messaging-and-purchases/README.md) |
| 05    | [Wallet](docs/phases/phase-05-wallet/README.md)                                                                   |
| 06    | [Rewards](docs/phases/phase-06-rewards/README.md)                                                                 |
| 07    | [Observability, BFF and hardening](docs/phases/phase-07-observability-bff/README.md)                              |

</details>

<details>
<summary><b>Architecture decision records</b></summary>

| ADR                                                        | Decision                                                                    |
| ---------------------------------------------------------- | --------------------------------------------------------------------------- |
| [0001](docs/adr/0001-microservices.md)                     | Microservices                                                               |
| [0002](docs/adr/0002-monorepo-npm-workspaces.md)           | Monorepo with npm workspaces                                                |
| [0003](docs/adr/0003-database-per-service.md)              | Database per service and polyglot persistence                               |
| [0004](docs/adr/0004-stores-in-purchases.md)               | Store registry in the Purchases service                                     |
| [0005](docs/adr/0005-test-toolchain.md)                    | Test toolchain                                                              |
| [0006](docs/adr/0006-service-stack.md)                     | Service stack: NestJS 11, Prisma 7 and jose                                 |
| [0007](docs/adr/0007-tokens-and-sessions.md)               | Access tokens, refresh token families and JWKS                              |
| [0008](docs/adr/0008-passwords-and-lockout.md)             | Password hashing and account lockout                                        |
| [0009](docs/adr/0009-gateway.md)                           | API gateway: hand-written proxy, Redis rate limit and circuit breakers      |
| [0010](docs/adr/0010-container-images.md)                  | Container images and the signing key in the environment                     |
| [0011](docs/adr/0011-single-token-audience.md)             | One audience for every access token                                         |
| [0012](docs/adr/0012-edge-and-deployment-like-stack.md)    | Nginx edge proxy, segmented networks and a deployment-like compose stack    |
| [0013](docs/adr/0013-signing-key-rotation-and-sessions.md) | Signing key rotation, bounded sessions and a progressive login delay        |
| [0014](docs/adr/0014-invoice-validation-rules.md)          | Invoice validation rules                                                    |
| [0015](docs/adr/0015-messaging-outbox-and-retries.md)      | Messaging: contracts, transactional outbox, inbox and retries               |
| [0016](docs/adr/0016-gateway-session-denylist.md)          | Session revocation at the gateway: a denylist fed by events                 |
| [0017](docs/adr/0017-purchases-service-rules.md)           | Purchases service: submission, the daily limit, review and the DLQ          |
| [0018](docs/adr/0018-wallet-ledger-balance-and-cache.md)   | Wallet: ledger, balance, earning rules and the balance cache                |
| [0019](docs/adr/0019-rewards-catalog-saga-and-vouchers.md) | Rewards: catalog, redemption saga, idempotency and vouchers                 |
| [0020](docs/adr/0020-observability-bff-and-shutdown.md)    | Observability, the customer home BFF, aggregated docs and graceful shutdown |

</details>

## Roadmap

`v1.0.0` completes the MVP and the hardening phases (0 to 7). Next, from the [implementation plan](docs/implementation-plan.md):

- [ ] **Phase 8: second-wave features.** A merchant role with tests against cross-store access, campaigns as a new consumer of `PurchaseApproved` without touching Purchases, and Google sign-in tested against a local OIDC provider.
- [ ] **Phase 9: AI assistant.** Tools that call the services with the customer's own token, retrieval with pgvector, and a deterministic fake model in tests.

## License

[MIT](LICENSE)
