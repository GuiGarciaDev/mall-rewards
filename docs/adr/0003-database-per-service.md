# ADR 0003 — Database per service and polyglot persistence

- **Status:** accepted
- **Date:** 2026-12-01

## Context

Services that share a database become coupled through the schema: one service's migration breaks another. At the same time, the data has different shapes and requirements.

## Decision

Each service exclusively owns its data. No service reads another service's database; data from another context arrives through events or APIs.

| Service   | Database   | Reason                                                                    |
| --------- | ---------- | ------------------------------------------------------------------------- |
| identity  | PostgreSQL | Relational data (user and roles) and uniqueness of email and CPF          |
| purchases | PostgreSQL | ACID transaction between the purchase and the outbox                      |
| wallet    | PostgreSQL | Points ledger: the balance is never inconsistent                          |
| rewards   | MongoDB    | Rewards with different shapes per type (documents with a flexible schema) |
| all       | Redis      | Cache, token revocation, idempotency, rate limiting and locks             |

Locally, the three PostgreSQL databases live in a single instance, with **one database and one user per service**. Each user can only connect to its own database (`REVOKE ALL ... FROM PUBLIC`). Isolation is enforced by the database, not by convention, and is verified by an integration test.

MongoDB runs as a single-node replica set, which is required for transactions.

## Alternatives considered

- **PostgreSQL with JSONB in Rewards:** would serve the flexible catalog well. MongoDB was chosen because the document model fits naturally and the project aims to show hands-on NoSQL experience. The cost is one more technology to operate.

## Consequences

- Queries that cross contexts require composition at the API (BFF in the gateway) or local replicas fed by events.
- Local connections to Mongo use `directConnection=true`, because the replica set advertises the internal host `mongo:27017`.
