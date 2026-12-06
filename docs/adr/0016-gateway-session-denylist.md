# ADR 0016 — Session revocation at the gateway: a denylist fed by events

- **Status:** accepted
- **Date:** 2026-12-03
- **Extends:** ADR 0007 (tokens and sessions), ADR 0009 (gateway), ADR 0013 (sessions API and `sid`)

## Context

Access tokens are JWTs that the gateway verifies by signature alone, so until Phase 4:

- logging out ended the refresh token but left its access token working until it expired, up to 15 minutes later;
- so did revoking a session, detecting refresh token reuse or logging out of every session.

NFR-GW08 asks the gateway to refuse such a token within 5 s of the revocation. NFR-G02 forbids the gateway from reading Identity's Redis.

## Decision

### Identity publishes the revocations (FR-ID15)

Every path that ends a session publishes `SessionRevoked` through the outbox:

- logout;
- refresh token reuse;
- `DELETE /auth/sessions/{id}`.

The event carries the user, the public session id (`sid`), the reason and `revokedAt`.

**Logout from all sessions** publishes one `SessionRevoked` per open session, plus `AllSessionsRevoked` with the user and the time.

### The gateway keeps a denylist in its own Redis

The consumer `gateway.session-revocations` writes two kinds of entry:

- `gateway:revoked-session:<sid>` for each revoked session;
- `gateway:revoked-before:<userId>`, the user's latest "logout from all sessions" time in milliseconds.

**Expiry.** Each entry expires one access token lifetime after the revocation. By then every token it could deny has expired on its own, so the denylist stays small and never needs cleanup.

**Duplicate or out-of-order events.** A Lua script keeps the latest time and only ever extends an expiry, so a repeated or late event changes nothing. The store's contract suite checks this against Redis, and an integration test publishes repeated and out-of-order events through RabbitMQ.

### The check

After the signature, the gateway reads both keys in one `MGET`. A token is refused (401) when:

- its `sid` is denied; or
- its `iat` is before the user's "revoked before" time.

**Whole seconds.** `iat` has a resolution of one second, so the revocation time is truncated to the second before comparing:

- a login made right after a logout-all, in the same second, still works;
- a token issued earlier in that same second passes the time check, but its session is in the denylist through its own `SessionRevoked`.

That is why logout-all also publishes one event per session.

### Fails open

If Redis cannot be read, the token is accepted and the failure is logged, as the rate limiter does. The exposure is the 15-minute lifetime the system had before this phase. Failing closed would turn a cache outage into every user being logged out.

If the broker is down, the revocations wait in Identity's outbox and arrive when it is back. The consumer's retries last one token lifetime; after that, a revocation is useless and goes to the DLQ.

### Rejected alternatives

- **Introspecting each token at Identity:** one more network hop on every request, and Identity becomes a dependency of every route.
- **Shorter access tokens:** a 1-minute token still misses the 5 s target and multiplies refreshes.
- **Reading Identity's session store:** forbidden by NFR-G02, and it would couple the gateway to Identity's key layout.

## Consequences

- A revocation reaches the gateway in about one outbox relay interval (1 s) plus the broker's latency. The E2E test checks the 5 s bound on the compose stack.
- The gateway now depends on RabbitMQ and on its Redis for revocations. Both failures degrade back to the previous behaviour rather than breaking requests.
- Every service behind the gateway inherits the check. A service that verified tokens without the gateway would not, which is one more reason for services to sit only on the backend network.
