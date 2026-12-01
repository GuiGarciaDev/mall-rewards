# ADR 0001 — Microservices

- **Status:** accepted
- **Date:** 2026-12-01

## Context

Mall Rewards has well-separated business contexts: identity, purchases (invoice validation), points wallet and rewards catalog. Invoice validation depends on a slow and unstable external service (SEFAZ), and purchase volume has seasonal peaks (Christmas, Black Friday, Mother's Day).

The project is also a portfolio piece, and the reference job posting asks for experience with microservices, messaging and event-driven architecture.

## Decision

Split the system into independent services (gateway, identity, purchases, wallet, rewards and fake-sefaz), each with its own database, communicating mainly through events on RabbitMQ.

## Consequences

**Gains**

- Independent scaling: Purchases can get more replicas during peaks without duplicating the rest.
- Fault isolation: with SEFAZ down, customers still check their balance and redeem rewards; invoices wait in the queue.
- Independent deploys: changing the earning rule does not require redeploying the authentication service.

**Costs**

- Eventual consistency between services, which requires an outbox, idempotent consumers and sagas.
- More infrastructure to operate and more network failure points.
- Harder debugging, mitigated with a correlation ID and distributed tracing (Phase 7).

**Honest caveat:** in a real product of this size, the recommended starting point would be a modular monolith, extracting Purchases first, since it is the context with the greatest need for scale and isolation. Clean Architecture in each service keeps that trade cheap in both directions.
