# ADR 0004 — Store registry in the Purchases service

- **Status:** accepted
- **Date:** 2026-12-01

## Context

Participating stores are used by three contexts: Purchases needs to recognize the invoice's CNPJ, Rewards shows the offers' store name and category, and Identity links merchants to a store.

## Decision

The store registry belongs to **Purchases**, which is the context that needs the data synchronously in the most critical rule (approving an invoice or not). Purchases publishes `StoreRegistered` and `StoreUpdated`; Rewards and Identity keep local copies fed by those events.

## Alternatives considered

- **Dedicated stores service:** would be the natural choice with more rules about stores (contracts, opening hours, location). Today it would add a service with no relevant business rule.

## Consequences

- Rewards and Identity live with eventual consistency: a newly registered store shows up in them a few moments later.
- If the stores domain grows, extracting it into its own service is straightforward, because the other services already consume only events.
