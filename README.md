# Mall Rewards

Loyalty and cashback platform for shopping malls, built as NestJS microservices in TypeScript.

The customer submits the access key of the invoice (NFC-e) for a purchase at a mall store, the system validates the invoice, credits points to the wallet, and the customer exchanges points for rewards (parking, cinema, store discounts).

> Portfolio project: runs locally with Docker, no external accounts and no production deploy. The integration with SEFAZ (the Brazilian tax authority's invoice service) is simulated by a dedicated service.

## Architecture

| Service    | Responsibility                                      | Persistence        |
| ---------- | --------------------------------------------------- | ------------------ |
| gateway    | Single entry point, authentication, rate limit, BFF | Redis              |
| identity   | Users, login, JWT and OAuth2                        | PostgreSQL + Redis |
| purchases  | Stores and invoice validation                       | PostgreSQL         |
| wallet     | Points ledger and earning rules                     | PostgreSQL + Redis |
| rewards    | Rewards catalog, redemptions (saga) and vouchers    | MongoDB + Redis    |
| fake-sefaz | SEFAZ simulation with latency and failures          | In memory          |

Asynchronous communication over RabbitMQ, with an outbox, idempotent consumers, retries and a DLQ.

## Getting started

Prerequisites: Node.js 26, npm 11 and Docker.

```bash
npm install
npm run setup           # infrastructure, signing key, migrations and the admin user
npm test
npm run build && npm run identity:start   # Identity on http://localhost:3001 (OpenAPI at /docs)
```

## Documentation

- [Requirements](docs/requirements.md)
- [Implementation plan](docs/implementation-plan.md)
- [Architecture decision records (ADRs)](docs/adr)
- Phase reports:
  - [Phase 00 — Foundation](docs/phases/phase-00-foundation/README.md)
  - [Phase 01 — Identity and cross-cutting libraries](docs/phases/phase-01-identity/README.md)
