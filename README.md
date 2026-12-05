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
npm run setup           # signing keys and local CA, then the stack: infrastructure, migrate and seed jobs, identity, purchases, fake-sefaz, gateway and edge
npm test
curl --cacert keys/edge/ca.crt https://127.0.0.1:8443/.well-known/jwks.json   # through the edge proxy and the gateway
```

## Documentation

- [Requirements](docs/requirements.md)
- [Implementation plan](docs/implementation-plan.md)
- [Architecture decision records (ADRs)](docs/adr)
- Runbooks: [signing key rotation](docs/runbooks/signing-key-rotation.md) · [compromised signing key](docs/runbooks/signing-key-compromise.md)
- Phase reports:
  - [Phase 00 — Foundation](docs/phases/phase-00-foundation/README.md)
  - [Phase 01 — Identity and cross-cutting libraries](docs/phases/phase-01-identity/README.md)
  - [Phase 02 — Gateway](docs/phases/phase-02-gateway/README.md)
  - [Phase 02A — Edge and network hardening](docs/phases/phase-02a-edge-hardening/README.md)
  - [Phase 02B — Sessions and signing keys](docs/phases/phase-02b-sessions-and-keys/README.md)
  - [Phase 03 — Purchases domain and Fake SEFAZ](docs/phases/phase-03-purchases-domain/README.md)
  - [Phase 04 — Messaging, the Purchases service and session revocation](docs/phases/phase-04-messaging-and-purchases/README.md)
  - [Phase 05 — Wallet](docs/phases/phase-05-wallet/README.md)
