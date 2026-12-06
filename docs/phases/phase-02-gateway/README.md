# Phase 02 — Gateway

## What was implemented

### Gateway service (`apps/gateway`)

- **Domain**: the route table (`/api/auth`, `/api/purchases`, `/api/wallet`, `/api/rewards` and `/.well-known/jwks.json`), the list of public endpoints, the rejection of dot segments and encoded separators, the circuit breaker state machine (closed → open → half-open with a single probe) and the rate limit rules, all running on the injected `Clock`.
- **Application**: `ForwardRequest`, which checks the path, routes, authenticates protected routes, applies the rate limits, consults the circuit breaker of the service and calls it, through the ports `AccessTokenVerifier`, `RateLimitCounter` and `UpstreamClient`.
- **Infra**:
  - a catch-all controller that forwards the raw body (up to 1 MiB), strips hop-by-hop headers, overwrites `X-Forwarded-For`/`-Proto`/`-Host` and sends the gateway's `X-Correlation-Id` upstream;
  - an upstream client on `node:http` with keep-alive agents and a timeout covering the whole response, body included;
  - a Redis counter (a Lua script with `INCR` + `PEXPIRE`) shared by every gateway instance;
  - JWT verification with `libs/auth` against Identity's JWKS;
  - Helmet, CORS limited to `GATEWAY_CORS_ORIGINS`, `/health/live` and `/health/ready` (Redis).
- **Answers**: 400 (unsafe path), 401 with `WWW-Authenticate: Bearer`, 404 (no route), 413 (body over 1 MiB), 429 with `Retry-After`, 502 (unreachable), 503 (circuit open, with `Retry-After`, or service not configured) and 504 (timeout), all as RFC 7807 problem details.

### Libraries

- **`@mall/http`**: non-critical health indicators (`critical: false`): when only those are down, `/health/ready` answers 200 with `"status": "degraded"` instead of 503. The gateway's Redis check is one.
- **`@mall/http`**: `ProblemException`, an error whose detail is shown to the client even with a 5xx status and which carries response headers (`Retry-After`, `WWW-Authenticate`). It is logged at `warn`; other 5xx errors keep their detail hidden and are logged at `error`.

### Containers

- Multi-stage `apps/identity/Dockerfile` and `apps/gateway/Dockerfile`: `node:26-alpine`, compiled code and production dependencies only, `USER node`, `HEALTHCHECK` on `/health/ready`.
- `docker-compose.yml` runs `identity` and `gateway` next to the infrastructure. Only the gateway publishes a port (`127.0.0.1:8080`).
- `npm run setup` starts the infrastructure, applies the migrations, seeds the admin, then builds and starts both services and waits until they are healthy. The CI E2E job runs it, so the E2E tests now go through the real containers.

### Changes to Identity

- The signing key moved from a file to the `IDENTITY_JWT_PRIVATE_KEY` variable (base64 of the PEM), generated into `.env` by `npm run setup`, which reuses the Phase 1 key file when it exists (ADR 0010).
- The Prisma generator sets `importFileExtension = "js"` explicitly; inside the image build it was inferred as `.ts`.
- `expiresIn` and `refreshExpiresIn` are rounded up. The JWT expiry is truncated to whole seconds, so rounding the time left made `expiresIn` 899 instead of 900 about half the time, depending on the millisecond of the request; the full integration run exposed it.

## Requirements covered

| ID       | Test(s)                                                                                                                                                                                                                                                                                            |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| FR-GW01  | `domain/routes.spec.ts` (prefix boundaries, dot segments), `application/forward-request.spec.ts`, `test/gateway.int-spec.ts` (path rewriting, query string, response relayed unchanged, 404/400/503, forwarding headers overwritten, hop-by-hop dropped), `test/gateway.e2e-spec.ts`               |
| FR-GW02  | `domain/routes.spec.ts`, `application/forward-request.spec.ts`, `test/gateway.int-spec.ts` (public routes without a token, `Authorization` reaches the upstream), `test/gateway.e2e-spec.ts`                                                                                                       |
| FR-GW03  | `application/forward-request.spec.ts`, `test/gateway.int-spec.ts` (missing, foreign-key, expired and malformed tokens: 401, upstream untouched), `test/gateway.e2e-spec.ts`                                                                                                                        |
| FR-GW04  | `test/gateway.int-spec.ts` (generated id equals the one the upstream receives; a client id is kept, a malformed one replaced), `test/gateway.e2e-spec.ts` (the id appears in the Identity container's logs)                                                                                        |
| NFR-GW01 | `domain/rate-limit.spec.ts` (100 vs 101, 10 vs 11, `Retry-After` rounding), `application/forward-request.spec.ts`, rate limit counter contract (in memory and Redis), `test/gateway.int-spec.ts` (11th login → 429, two instances, 101 simultaneous requests, Redis down: still serving and ready) |
| NFR-GW02 | `domain/circuit-breaker.spec.ts`, `application/forward-request.spec.ts`, `test/gateway.int-spec.ts` (504 within the timeout, stalled body, 502, circuit opens and the upstream counter stays at N, probe closes it)                                                                                |
| NFR-GW03 | `infra/containers.e2e-spec.ts` (only the gateway has a host port binding)                                                                                                                                                                                                                          |
| NFR-GW04 | `test/gateway.int-spec.ts` (exactly 1 MiB forwarded, 1 MiB + 1 byte and a chunked body over 1 MiB → 413, Helmet headers, CORS allowed and denied origins)                                                                                                                                          |
| NFR-G24  | `infra/containers.e2e-spec.ts` (`id -u` ≠ 0 and `USER node`, healthcheck declared and healthy, image without dev dependencies or sources)                                                                                                                                                          |

Paths without a prefix are under `apps/gateway/src/`; `test/` is `apps/gateway/test/`. The rate limit counter contract is `test/contracts/rate-limit-counter.contract.ts`, run by `test/in-memory-adapters.spec.ts` and `test/redis-rate-limit.counter.int-spec.ts`.

## Deferred

- **NFR-GW05** (proxy overhead p95 < 20 ms) is measured with k6 in Phase 7.
- **FR-GW05–07** (BFF and aggregated `/docs`) belong to Phase 7, as the plan states.

## Technical decisions

- [ADR 0009 — API gateway: hand-written proxy, Redis fixed-window rate limit and per-instance circuit breakers](../../adr/0009-gateway.md)
- [ADR 0010 — Container images and the signing key in the environment](../../adr/0010-container-images.md)

Smaller decisions:

- Logout is public at the gateway: it authenticates with the refresh token in its body and must work after the access token expired. FR-GW02 in `docs/requirements.md` now lists it.
- Requests rejected for a missing or invalid token are not counted by the rate limiter.
- Upstreams answering 4xx do not count as circuit breaker failures.
- The integration tests give the gateway's Redis client a 5 s command timeout instead of 500 ms: with every suite running containers in parallel, Redis occasionally took longer, the limiter failed open (as designed) and the counts went wrong.

## How to run and test

```bash
npm install
npm run setup                 # infrastructure, key, migrations, admin, identity and gateway containers
curl -i http://127.0.0.1:8080/api/auth/me      # 401 problem details from the gateway
npm run test:unit
npm run test:int              # its own Redis container and real HTTP upstreams
npm run test:e2e              # against the npm run setup stack, through the gateway
npm run test:mutation
npm run req:check
```

To run the gateway on the host instead: `npm run infra:up`, `npm run build`, `npm run identity:start` and `npm run gateway:start` (port 3000, configured by `.env`).

## Measured results

| Metric            | Result                                                                     |
| ----------------- | -------------------------------------------------------------------------- |
| Unit tests        | 435 (326 at the end of Phase 1)                                            |
| Integration tests | 127 (98 at the end of Phase 1)                                             |
| E2E tests         | 16 (9 new: 2 through the gateway, 7 on containers)                         |
| Coverage (unit)   | 97.0% statements · 96.0% branches · 99.0% functions                        |
| Mutation score    | 88.31% overall; 100% in the gateway domain and application (threshold 80%) |

### How the tests were validated against false positives

Besides Stryker, each central guarantee was broken on purpose and the expected test went red:

| Sabotage                                                                | Test that failed                                                                   |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Correlation id not sent upstream                                        | `FR-GW04 FR-GW02: the upstream receives the generated X-Correlation-Id…` (+1 more) |
| Rate limit key unique per instance (not shared)                         | `NFR-GW01: two gateway instances sharing Redis add up to the same login limit…`    |
| 5xx responses not counted by the breaker                                | `NFR-GW02: opens the circuit after N failures: 503 and the upstream counter…`      |
| Upstream timeout 100× longer                                            | `NFR-GW02: answers 504 once the upstream timeout passes`                           |
| Body limit of 1 MiB + 1 byte                                            | `NFR-GW04: rejects 1 MB + 1 byte with 413 without calling the upstream`            |
| Helmet removed                                                          | `NFR-GW04: sets the Helmet security headers and hides the framework`               |
| Client `X-Forwarded-For` passed through                                 | `FR-GW01: overrides forwarding headers chosen by the client…`                      |
| `USER node` removed from the gateway image; port published for identity | `NFR-G24: gateway runs as a non-root user`; `NFR-GW03: the gateway is the only…`   |
| `ProblemException` handling removed from the filter                     | `NFR-G20: shows the detail and headers of a problem exception…` (+1 more)          |
| Production image installed with `npm ci --workspace` (first version)    | `NFR-G24: the multi-stage image of identity ships compiled code without dev…`      |

Independent proofs: the tokens of the integration tests are signed with `jose` directly and served from a real JWKS endpoint of the test upstream; the rate limit keys and their expiry are read from Redis directly; the E2E test finds the gateway's correlation id in the Identity container's own log output; container properties are read with `docker inspect` and `docker compose exec`, not from the compose file.

### Problems found and fixed

- `npm ci --workspace` still installs the production dependencies of every workspace, and npm installs the optional peers of `@prisma/client` (the Prisma CLI and TypeScript). The first identity image carried testcontainers, Prisma and TypeScript; the container test caught it. The production stage now removes the other workspaces' manifests and installs with `--legacy-peer-deps` (identity: 448 MB → 160 MB of `node_modules`).
- A key file mounted into a non-root container is unreadable on Linux when the host uid differs, as on the CI runner; the key moved to an environment variable.
- The generated Prisma client imported `.ts` files inside the image build (see above).
- `expiresIn` rounding in Identity (see above).
- The integration job of the first CI run passed every test and then never exited. CI runners have 2 vCPUs, so Jest runs every suite in its own process, and a Redis connection a test helper opened and then replaced was never closed; on a developer machine each suite runs in a worker that Jest kills at the end, which hid it. The helper was fixed and every CI job now has `timeout-minutes`.
- Mutation testing took 27 minutes in CI (one test runner on 2 vCPUs, with 171 static mutants taking 75% of the time). Pull requests now run it incrementally, reusing the results of the branch or of `develop`; pushes to `develop` and `main` run every mutant. `ignoreStatic` was rejected: the static mutants are the route table and the limits, exactly what must stay tested.
- Stryker found the half-open check in `CircuitBreaker.recordFailure` redundant (the failure count is only reset by a success, so a failed probe is always past the threshold) and the Bearer regex anchors untested; the check was removed and two cases were added.

## Known limitations and next steps

- Circuit breakers are per gateway instance: with N instances, a failing service receives up to N × 5 requests before every breaker opens (ADR 0009).
- The rate limiter fails open when Redis is unavailable. Readiness stays 200 with `"status": "degraded"`, so an alert on that status (Phase 7, with metrics) is what makes the outage visible.
- Responses are buffered whole; large downloads would need streaming.
- The images are built locally; publishing them to GHCR (NFR-G27) comes with the release pipeline.
- A review of the token flow at the end of this phase found seven risks for a deployed version: client IP behind a proxy, no TLS and published infrastructure ports, no limiter without Redis, a single audience, no key rotation, no absolute session lifetime, and access tokens valid after logout. Each has an owner phase in the [security hardening plan](../../implementation-plan.md#security-hardening-plan): Phases 2A and 2B, and Phase 4.
- Identity and the gateway share one Redis, so a flood of rate limit keys could push sessions out under memory pressure; Phase 2A gives each service its own instance (NFR-G31).
- **Next phases:** 2A (Nginx edge proxy with TLS and a coarse limit, networks, one Redis per service), 2B (sessions and signing keys) and 3 (Purchases domain and Fake SEFAZ), independent of each other.
