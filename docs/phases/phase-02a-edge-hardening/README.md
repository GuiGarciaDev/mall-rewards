# Phase 02A — Edge and network hardening

The token review at the end of Phase 2 listed what would go wrong if the stack were deployed as it was. This phase handles the risks that belong to the edge and the network (risks 1, 2, 3 and 3b of the [security hardening plan](../../implementation-plan.md#security-hardening-plan)); the session and key risks are Phase 2B.

## What was implemented

### Gateway (`apps/gateway`)

- **Trusted proxies** (`infra/http/trusted-proxies.ts`): `GATEWAY_TRUSTED_PROXIES` takes IPv4 and IPv6 addresses and ranges. The client address is the rightmost `X-Forwarded-For` entry that is not a trusted proxy, read only when the connection itself comes from one; IPv4-mapped IPv6 addresses (`::ffff:a.b.c.d`) are matched as IPv4, and a malformed entry stops the walk at the last trusted hop. `X-Forwarded-Proto` is taken from trusted proxies only. With nothing configured the socket address is used, as before.
- **IPv6 by `/64`** (`domain/rate-limit.ts`): rate limit buckets of IPv6 clients are keyed by their `/64` prefix, in Redis and in memory, since one client usually holds the whole prefix.
- **Rate limiting without Redis**: `ResilientRateLimitCounter` (application) counts in Redis through the domain `CircuitBreaker`; after 3 failures it counts in memory for 5 s and then lets one request probe Redis again. The in-memory counter (`infra/memory/in-memory-rate-limit.counter.ts`) is bounded: ended windows are swept at most once a minute, driven by traffic rather than a timer, and past 100,000 windows the oldest is dropped. All three values are configurable (`GATEWAY_RATE_LIMIT_STORE_*`, `GATEWAY_RATE_LIMIT_FALLBACK_MAX_ENTRIES`).
- `GATEWAY_REDIS_URL` replaces `REDIS_URL`.

### Edge proxy (`infra/edge`)

- `nginxinc/nginx-unprivileged` serving HTTPS on 8443 and, on 8080, only a 308 redirect to HTTPS. Both are published on `127.0.0.1` and are the stack's only published ports.
- HSTS set by the edge, with the gateway's copy hidden so the header is sent once.
- `X-Forwarded-For` overwritten with the address Nginx saw; the gateway trusts the edge's fixed address `10.250.0.10`.
- A coarse `limit_req` per client address (20 r/s, burst 40, 10 MB zone), answering 429 as problem details.
- `npm run setup` creates a local CA and the server certificate once, under `keys/edge/` (not versioned), running `generate-certificates.sh` with openssl in a throwaway Alpine container. The CA key is deleted after signing. The E2E tests trust `keys/edge/ca.crt` through `tls.setDefaultCACertificates` (`infra/trust-edge-ca.ts`, a Jest `setupFiles` entry).

### Compose stack

- **One Redis per service:** `redis-identity` (sessions, `noeviction`, persisted) and `redis-gateway` (rate limit counters, `maxmemory 64mb`, `volatile-ttl`, no persistence), each with its own password.
- **Jobs:** `identity-migrate` runs `prisma migrate deploy` from a new `migrate` target of the identity Dockerfile, which holds only the Prisma CLI and the migrations; `identity-seed` runs the admin seed from the service image. `identity` waits for both with `service_completed_successfully`. `npm run setup` no longer touches the databases from the host.
- **No infrastructure ports:** databases, Redis and RabbitMQ publish nothing in `docker-compose.yml`. `docker-compose.dev.yml` publishes them on `127.0.0.1` for `npm run infra:up` and host-run services.
- **Networks:** `edge` (`10.250.0.0/24`: edge proxy and gateway) and `backend` (gateway, identity, jobs, databases, Redis, RabbitMQ).

### Tests that changed shape

- Every E2E test now goes through `https://127.0.0.1:8443`, Nginx and the gateway, including the Phase 1 identity tests.
- The infrastructure checks in `infra/compose.e2e-spec.ts` run their clients inside the containers (`docker compose exec`), since no port is published.
- `libs/testing/src/containers/images.spec.ts` matches compose services named `kind` or `kind-*`, so both Redis instances are checked against the Testcontainers image.

## Requirements covered

| ID       | Test(s)                                                                                                                                                                                                                                                                                                                                                                                                           |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| NFR-GW06 | `infra/http/trusted-proxies.spec.ts` (no header, trusted-only hops, spoofed leftmost entries, range edges, `::ffff:` addresses, malformed entries, `X-Forwarded-Proto`), `infra/config.spec.ts`, `test/gateway.int-spec.ts` (separate buckets behind a trusted proxy, shared bucket from an untrusted address, protocol), `infra/edge.e2e-spec.ts` (a client-written address is never the key)                    |
| NFR-GW07 | `domain/rate-limit.spec.ts` (`/64` keys), `application/resilient-rate-limit-counter.spec.ts`, `infra/memory/in-memory-rate-limit.counter.spec.ts` (sweep, cap, oldest dropped) and the rate limit counter contract, `infra/config.spec.ts`, `test/gateway.int-spec.ts` (Redis stopped: 11th login → 429, ready degraded; Redis paused: answers within 100 ms once the breaker opens, counts in Redis again after) |
| NFR-GW09 | `infra/edge.e2e-spec.ts` (120 simultaneous requests: some get Nginx's 429 problem details, and the gateway's Redis counted exactly the ones that passed)                                                                                                                                                                                                                                                          |
| NFR-GW03 | `infra/containers.e2e-spec.ts` (the edge proxy is the only container with port bindings, all on `127.0.0.1`; it runs as non-root)                                                                                                                                                                                                                                                                                 |
| NFR-G28  | `infra/edge.e2e-spec.ts` (HTTPS trusted through the local CA and rejected with public roots only, a single HSTS header, 308 to the same path over HTTPS)                                                                                                                                                                                                                                                          |
| NFR-G29  | `infra/containers.e2e-spec.ts` (networks of every container from `docker inspect`; from a container on the edge network the gateway resolves, identity and the databases do not)                                                                                                                                                                                                                                  |
| NFR-G30  | `infra/containers.e2e-spec.ts` (both jobs exited 0, identity started after both finished, no infrastructure port without the override, the override publishes only on `127.0.0.1`)                                                                                                                                                                                                                                |
| NFR-G31  | `infra/redis-isolation.e2e-spec.ts` (policies and limits read with `CONFIG GET`; the gateway's Redis filled until it evicts, after which a session created before still refreshes and the identity Redis evicted nothing), `infra/compose.e2e-spec.ts` (each instance requires its own password)                                                                                                                  |

Paths without a prefix are under `apps/gateway/src/`; `test/` is `apps/gateway/test/`.

## Technical decisions

- [ADR 0011 — One audience for every access token](../../adr/0011-single-token-audience.md) (risk 4: kept, with the conditions that reopen it)
- [ADR 0012 — Nginx edge proxy, segmented networks and a compose stack run as it would be deployed](../../adr/0012-edge-and-deployment-like-stack.md), which supersedes the socket-only client address and the fail-open limiter of ADR 0009 and the gateway's published port of ADR 0010

Smaller decisions:

- The edge **overwrites** `X-Forwarded-For` instead of appending (`$proxy_add_x_forwarded_for`). It is the first hop under our control, so nothing before it can be trusted.
- The breaker around Redis reuses the gateway's `CircuitBreaker`. A paused Redis still costs the first requests their 500 ms command timeout, and each login touches two buckets, so the breaker opens on the second login.
- The in-memory sweep runs on requests, not on a timer: no handle to close on shutdown, and an idle instance holds nothing new to sweep.
- The certificates are created in a container so the host needs no openssl or mkcert, on Windows included.

## How to run and test

```bash
npm install
npm run setup                 # key, local CA, images, infrastructure, jobs, identity, gateway, edge
curl -i --cacert keys/edge/ca.crt https://127.0.0.1:8443/api/auth/me   # 401 through Nginx and the gateway
curl -i http://127.0.0.1:8080/api/auth/me                              # 308 to HTTPS
npm run test:unit
npm run test:int
npm run test:e2e              # against the npm run setup stack, over HTTPS
npm run test:mutation
npm run req:check
```

`npm run infra:up` starts only the infrastructure, with its ports on `127.0.0.1`, for services run on the host.

## Measured results

| Metric            | Result                                                                                                      |
| ----------------- | ----------------------------------------------------------------------------------------------------------- |
| Unit tests        | 479 (435 at the end of Phase 2)                                                                             |
| Integration tests | 131 (127)                                                                                                   |
| E2E tests         | 49 (16)                                                                                                     |
| Coverage (unit)   | 97.1% statements · 96.15% branches · 99.07% functions                                                       |
| Mutation score    | 89.49% overall (88.31%); gateway 99.15%: `rate-limit.ts` 97.83%, `trusted-proxies.ts` 97.87%, the rest 100% |

The two gateway survivors are equivalent mutants: a non-empty list in place of `[]` for the groups after `::` when the address has none, which only adds groups past the `/64` prefix that is kept, and `header ?? ''` where an absent header already yields no address.

### How the tests were validated against false positives

Every new test was seen failing before it passed. Besides Stryker, the central guarantees were broken on purpose:

| Sabotage                                                                            | Test that failed                                                                         |
| ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `redis-gateway` with `noeviction`                                                   | both `NFR-G31` tests                                                                     |
| Nginx appending to the client's `X-Forwarded-For`, gateway trusting the edge subnet | `NFR-GW06: the gateway counts the client the edge saw, not an address the client wrote`  |
| Controller still reading the socket address instead of `TrustedProxies`             | `NFR-GW06: behind a trusted proxy, each forwarded client gets its own login bucket` (+1) |

Independent proofs: counts and keys are read from Redis with `redis-cli` inside the container, eviction from `INFO stats`, ports and networks from `docker inspect`, job exit codes and start times from the containers themselves, and name resolution from a throwaway container attached to the edge network.

### Problems found and fixed

- Nginx answered its own 429 as `application/json`: the content type came from the `.json` extension of the requested path (`/.well-known/jwks.json`). The 429 location now clears `types` so `default_type` applies.
- Trusting the whole edge subnet looked right but was spoofable: published ports reach Nginx from the network's gateway address, which is inside the subnet. Only the edge's fixed address is trusted now.
- `setup` started only the services identity and the gateway depend on, leaving MongoDB and RabbitMQ down; the stack list now names every service.
- The NFR-G30 ordering test failed after a manual `docker compose up` ran the jobs again while identity kept running. The test now recreates identity before comparing the times.
- `mongosh --eval` prints the value of the last expression; the transaction check now ends with the `print` it asserts.

## Known limitations and next steps

- The edge limit and the in-memory fallback are per instance; with N instances, up to N times the limit gets through.
- Locally, Docker Desktop forwards every client from the same address, so all local clients share one edge bucket and one gateway bucket.
- `backend` is not an `internal` network, because the development override publishes ports from it; a deployment would make it internal.
- The local CA has to be trusted by hand in a browser (`keys/edge/ca.crt`); a new `keys/edge` means a new CA.
- A breaker-open alert needs the metrics of Phase 7; until then the warning log and readiness `degraded` are the signals.
- **Next:** Phase 2B (signing key rotation, absolute session lifetime, a sessions API and, as a candidate, a per-account progressive delay on login) and Phase 3 (Purchases), independent of each other.
