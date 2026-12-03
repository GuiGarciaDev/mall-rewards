# ADR 0012 — Nginx edge proxy, segmented networks and a compose stack run as it would be deployed

- **Status:** accepted
- **Date:** 2026-12-02
- **Supersedes in part:** ADR 0009 (client address from the socket only; the limiter fails open without Redis) and ADR 0010 (the gateway publishes the port; migrations run from the host)

## Context

The project runs only locally, but it is built as if it were going to be deployed. The token review at the end of Phase 2 found that, deployed as it was, the stack would have no TLS, every database port published, migrations run from a developer's machine, every client sharing one rate limit bucket behind a proxy, sessions and rate limit counters in the same Redis, and no rate limit at all without Redis (risks 1, 2, 3 and 3b of the security hardening plan).

## Decision

**Nginx at the edge.** An `nginx-unprivileged` container is the only one with published ports: HTTPS on 8443 and HTTP on 8080, which only redirects (308) to HTTPS. It terminates TLS, sets HSTS (hiding the gateway's, so the header is sent once), and forwards plain HTTP to the gateway on the edge network. Nginx was chosen over Caddy for being the most common edge proxy in deployments a backend developer meets; Caddy's automatic certificates are not needed with a local CA.

**A local CA from `npm run setup`.** A throwaway Alpine container runs `openssl` (`infra/edge/generate-certificates.sh`), so the host needs neither openssl nor mkcert. It creates a CA and a server certificate for `localhost` and `127.0.0.1`, and **deletes the CA's private key**: nothing else can ever be signed by it, and a new certificate means a new CA. `keys/edge/ca.crt` is what `curl --cacert` and the E2E tests trust; the tests add it to Node's default CA list (`tls.setDefaultCACertificates`) and never turn verification off. The server key is world-readable on the host, since Nginx reads it as its own non-root user whatever uid owns the file; it is a local key, never versioned, and never leaves the machine.

**Client address.** The gateway trusts only the edge proxy's fixed address (`GATEWAY_TRUSTED_PROXIES: 10.250.0.10`), not the whole edge subnet: connections to published ports reach Nginx from the network's gateway address, `10.250.0.1`, and trusting the subnet would let a client's own `X-Forwarded-For` entry through. Nginx, the first hop under our control, **overwrites** `X-Forwarded-For` with the address it saw instead of appending to the client's. The gateway still resolves the rightmost untrusted address (NFR-GW06), which keeps it correct if a load balancer is added in front.

**Two limits, two jobs.** Nginx applies a coarse per-address `limit_req` (20 requests per second, burst 40) in a fixed 10 MB zone, answering 429 as problem details. It absorbs floods before they cost the gateway anything. It cannot replace the gateway's limits (NFR-GW01): it does not read the JWT, so it cannot limit per user, and each Nginx instance counts on its own.

**One Redis per service.** `redis-identity` keeps refresh token families with `noeviction`: under memory pressure it rejects writes, which is visible and recoverable, instead of silently dropping a session. `redis-gateway` keeps rate limit counters with a 64 MB `maxmemory`, `volatile-ttl` (the counters closest to expiring go first) and no persistence. Each has its own password.

**Rate limiting without Redis.** A circuit breaker around Redis (the gateway's own `CircuitBreaker`) opens after 3 failures; while it is open, the counts go to a per-instance in-memory counter, and after 5 s one request probes Redis again. A Redis that hangs costs at most a few requests their 500 ms timeout instead of costing every request. The in-memory counter is bounded: windows are swept once they end, and past 100,000 entries the oldest window is dropped. IPv6 clients are counted by their `/64` prefix, in Redis as well.

**The stack runs as it would be deployed.** Migrations run as a one-off `identity-migrate` job from a `migrate` image target with only the Prisma CLI and the migrations; `identity-seed` runs the admin seed from the service image; `identity` starts only after both exit 0. The infrastructure publishes no port in `docker-compose.yml`; `docker-compose.dev.yml` publishes them on `127.0.0.1` for `npm run infra:up`.

**Networks.** `edge` (edge proxy, gateway; fixed subnet `10.250.0.0/24`) and `backend` (gateway, services, jobs, databases, Redis, broker). The gateway is the only container on both. `backend` is not `internal`: an internal network cannot publish ports, and the development override needs them; a deployment would make it internal.

## Alternatives considered

- **Trusting the edge subnet** instead of one address: simpler, but spoofable, as described above, and as the E2E test proved when the configuration was sabotaged that way.
- **Keeping the CA key** to reissue certificates: convenient, but a CA key on disk can sign a certificate for any name the machine trusts it for.
- **Failing closed without Redis:** turns a Redis outage into a full API outage; the in-memory fallback keeps a limit without that cost.
- **One Redis with key prefixes:** cannot give sessions and counters different eviction policies.

## Consequences

- Every E2E test goes through HTTPS, Nginx and the gateway, as a client would.
- The edge limit and the fallback limit are per instance: with N instances, up to N times the limit gets through.
- Behind Docker Desktop's port forwarding every local client reaches Nginx from the same address, so locally they all share one edge bucket and one gateway bucket.
- The server certificate is valid for 397 days; deleting `keys/edge` and running `npm run setup` issues a new CA and certificate, which must be trusted again.
