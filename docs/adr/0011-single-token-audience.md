# ADR 0011 — One audience for every access token

- **Status:** accepted
- **Date:** 2026-12-02

## Context

Every access token Identity issues carries the same audience, `mall-rewards` (ADR 0007), and the gateway and each service accept any token with it. The token review at the end of Phase 2 listed this as risk 4 of the security hardening plan: a token issued for one purpose is accepted everywhere, so a token that leaks from one service, or is replayed by one, works against all the others.

Per-service audiences (`aud: mall-rewards-wallet`) are the usual answer. A client then needs a token per service, requested with resource indicators (RFC 8707) or obtained through token exchange (RFC 8693), and each service accepts only tokens minted for it.

## Decision

**Keep a single audience.** The reasons hold for the system as it is now:

- **One first-party client.** The only client is the project's own frontend, through the gateway. It legitimately calls every service on behalf of the same user, so it would ask for a token for each one; splitting the audience would not take any access away from it.
- **The services are not reachable on their own.** They publish no port and sit on the backend network (NFR-GW03, NFR-G29); every request crosses the gateway, which verifies the token before forwarding it.
- **Authorization is by role and ownership, in each service.** What a token allows is decided by its `role` and by the service checking that the resource belongs to `sub` (NFR-G10). The audience would add a check that every token issued today passes.

The cost of per-service audiences is real: a token endpoint that mints scoped tokens, a client that manages several of them and refreshes each, and a gateway that picks the right one. It buys protection against a threat the system does not have yet.

## When to revisit

Any of these changes the balance, and should reopen this decision:

- **A third-party client** gets tokens (a partner integration, a mall's own app): its tokens must be limited to the services and operations it was granted, with per-service audiences and a `scope` claim.
- **A service with a narrower audience of users**, such as a merchant or back-office API, becomes reachable by a client other than the frontend.
- **A service that calls another service with the user's token.** Forwarding a token that every service accepts turns a compromised service into a way into the others; token exchange gives the downstream call a token of its own.

## Consequences

- One verification configuration (`JWT_AUDIENCE`) for the gateway and every service.
- A leaked access token is valid against every service for up to 15 minutes; the defenses are its short lifetime, the services being reachable only through the gateway, and, from Phase 4, revocation of the session's tokens at the gateway (NFR-GW08).
