# ADR 0009 — API gateway: hand-written proxy, Redis fixed-window rate limit and per-instance circuit breakers

- **Status:** accepted
- **Date:** 2026-12-01

## Context

The gateway is the single entry point (NFR-GW03). It routes by prefix (FR-GW01), rejects protected routes without a valid JWT (FR-GW02, FR-GW03), propagates the correlation id (FR-GW04), limits requests per user and login attempts per IP across instances (NFR-GW01), and protects clients from slow or failing services with a 5 s timeout and a circuit breaker per service (NFR-GW02). Its proxy overhead must stay under 20 ms at p95 (NFR-GW05, measured in Phase 7).

## Decision

**A NestJS app with a hand-written proxy**, following the same Clean Architecture as the services:

- `domain`: the route table, the public endpoints, the circuit breaker state machine and the rate limit rules. All of them are pure and run on the injected `Clock`, so the boundaries (the 10th vs the 11th attempt, the last millisecond of the open period) are unit-tested and mutation-tested.
- `application`: `ForwardRequest` applies, in order: path safety, routing, authentication, rate limits, circuit breaker, upstream call. Each step is a port (`AccessTokenVerifier`, `RateLimitCounter`, `UpstreamClient`).
- `infra`: a catch-all controller, `node:http` with keep-alive agents for the upstream calls, and Redis for the counters.

Libraries such as `http-proxy-middleware` and `opossum` were left out: the proxy is about a hundred lines, and having the breaker and the routing in the domain is what makes them testable without the network.

**Routing.** `/api/<context>/*` goes to that context's service with `/api` removed (`/api/auth/login` → identity `/auth/login`), so each service keeps its routes under its own prefix. `/.well-known/jwks.json` goes to Identity unchanged. A service without a configured address answers `503`, so the routes for Purchases, Wallet and Rewards already exist before the services do. Paths with dot segments or encoded separators (`/api/auth/login/..%2fme`) are rejected with `400`, since the service could normalize them into a route other than the one the gateway checked.

**Public routes** are an explicit list of method and path: register, login, refresh, logout and the JWKS (FR-GW02). Logout is public because it authenticates with the refresh token in its body, and must work after the access token expired; it grants nothing the refresh route, also public, does not already grant to whoever holds that token. Everything else requires a valid access token, verified with `libs/auth` against Identity's JWKS. The services still verify the token on their own (NFR-G10).

**Body.** The body is read as raw bytes, up to 1 MiB, and forwarded unchanged. Reading it whole keeps the timeout and the 413 simple; the services' payloads are small JSON documents.

**Rate limit.** A fixed window that starts on the first hit, counted in Redis by a Lua script (`INCR` + `PEXPIRE`, atomic), so every gateway instance adds up to the same count. Authenticated requests count per user, anonymous ones per IP, and `POST /api/auth/login` also counts in a separate per-IP bucket of 10 per minute. The client IP is the socket address: `X-Forwarded-For` from the client is not trusted, and the gateway overwrites it for the services.

The limiter **fails open**: if Redis does not answer within 500 ms, the request goes through and a warning is logged. The limits protect capacity; brute force on a single account is also stopped by Identity's lockout (ADR 0008). Redis is therefore a **non-critical** readiness check: `/health/ready` keeps answering 200, with `"status": "degraded"` and `redis: down` in the body. Answering 503 would take every gateway out of the load balancer, turning the Redis outage into the full API outage that failing open avoids. The warning logs and the degraded status are what an operator watches.

**Circuit breaker.** One per service and per gateway instance, in memory. It opens after 5 consecutive failures (timeouts, unreachable service, 5xx responses), answers `503` with `Retry-After` while open, and after 30 s lets a single probe through. 4xx responses are not failures: they are the service working correctly.

**Errors** are RFC 7807 problem details. The `ProblemException` added to `libs/http` lets the gateway show the detail of a 502, 503 or 504 (which service, and when to retry) while other 5xx errors keep their detail hidden.

## Alternatives considered

- **Sliding window or token bucket:** smoother at the window edges, where a fixed window can let up to twice the limit through in a short burst. Not worth the extra Redis state for this project; the window size and the limits are the ones in the requirements.
- **Circuit state in Redis:** all instances would open together, but every request would pay a Redis round trip and the breaker would depend on Redis being up. Per-instance breakers converge on their own, since every instance sees the same failing service.
- **Fail closed when Redis is down:** safer against abuse, but turns a cache outage into a full API outage.

## Consequences

- With N gateway instances, a failing service receives up to N × 5 requests before every breaker is open.
- When Identity is down and the gateway has no cached JWKS, protected routes answer 401 instead of 503. The JWKS is cached after the first fetch (jose's default), so this only happens right after the gateway starts.
- Responses are buffered whole, which is fine for JSON APIs but would need streaming for large downloads.
