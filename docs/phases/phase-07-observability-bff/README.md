# Phase 07 — Observability, BFF and hardening

This phase makes the platform observable and gives the gateway features of its own.

- One trace follows a request across the services and through RabbitMQ, outbox included, to Jaeger.
- Every service exposes Prometheus metrics; Prometheus scrapes them, and Grafana, behind the edge proxy, shows them on dashboards kept in the repository.
- `GET /api/me/home` composes the customer's home from three services and degrades section by section.
- `/docs` is one OpenAPI document for every service, as the gateway serves it.
- Every service drains its requests and consumers on SIGTERM and exits within 10 s.
- k6 scripts measure the latency targets of the earlier phases.

## What was implemented

### `libs/observability` (new)

- `startTracing(service)`: the OpenTelemetry Node SDK with OTLP over HTTP; http, express, pg, ioredis, mongodb and undici instrumented, the last four only inside a request or a message; `/health` and `/metrics` not traced. Off without `OTEL_EXPORTER_OTLP_ENDPOINT`.
- `Metrics`: a prom-client registry per application with a default `service` label and the Node.js default metrics.
- `useMetrics(app, metrics)`: `http_server_request_duration_seconds{method,route,status_code}` by route pattern, and `GET /metrics`, both ahead of Nest's routing.

### `libs/http`, `libs/logger`, `libs/messaging`

- `installGracefulShutdown`: on SIGTERM or SIGINT, closes the application (the HTTP server waits for the requests in flight, the modules stop their consumers, relays and jobs), flushes the spans and exits 0; past 9 s it exits 1.
- The correlation id is the span attribute `mall.correlation_id`; every log line written inside a span has `traceId` and `spanId`.
- The outbox stores the W3C `traceparent` with the message; the publisher opens a `PRODUCER` span from it and injects its own context into the AMQP headers; the consumer opens a `CONSUMER` span from the headers.
- `libs/testing`: `SpanRecorder`, an in-memory tracer provider for tests, and `metricSample`, which reads one sample of a Prometheus exposition.

### Services

- Each `main.ts` imports `tracing.ts` first and installs the graceful shutdown; each application exposes `/metrics`.
- **Business metrics:** `purchases_validations_total{outcome}` (the status a validation moved the purchase to) and `rewards_redemptions_settled_total{outcome}` (`issued`, `insufficient_balance`, `timeout`, `reversed`).

### Gateway

- **`GET /api/me/home`** (`ComposeHome`): the balance (`/wallet/me`), the last 5 purchases and the 5 cheapest rewards on display, asked for at once with the customer's own token. Each section is `{ "available": true, "data": … }` or `{ "available": false }`; a section times out after `GATEWAY_HOME_SECTION_TIMEOUT_MS` (2 s). It goes through the proxy's guard (token, revocation, rate limit) and counts as one request; only customers have a home (403).
- **`/docs` and `/docs/json`** (`AggregateDocs`, `mergeApiDocuments`): each service's `/docs/json` read, its paths rewritten to the gateway's, schemas namespaced by service and their `$ref`s rewritten, operation ids prefixed, internal paths left out; a complete document is cached for a minute, and a service that cannot be read is listed in `x-unavailable-services`.
- **Refactoring:** `RequestGuard` (authentication, revocation, rate limits) and `UpstreamCalls` (one circuit breaker per service) are shared by the proxy, the home and the docs.
- **Metrics:** `gateway_upstream_request_duration_seconds{upstream,outcome}`, `gateway_proxy_overhead_seconds` (the request's time less the service's) and `gateway_circuit_state{upstream,state}`.

### Compose stack

- **`jaeger`** (2.20; 2.21 dropped the query API Grafana reads) and **`prometheus`** on the `backend` network and a new internal `telemetry` one; **`grafana`** on `edge` and `telemetry`, never on `backend`.
- **Prometheus** scrapes the five services and RabbitMQ's built-in exporter (per-queue depth from `/metrics/detailed`) every 5 s, and evaluates `infra/prometheus/alerts.yml`: a service down, an open circuit, 5xx above 5 %, the gateway overhead above 20 ms, messages in a DLQ, a queue backlog.
- **Grafana** is served by the edge proxy on its own port, `https://127.0.0.1:3443` (`EDGE_GRAFANA_PUBLISHED_PORT`), user `admin` and `GRAFANA_ADMIN_PASSWORD`. The data sources and the "Services" and "Business" dashboards are provisioned from `infra/grafana`; Grafana calls nothing outside the stack.
- **The edge proxy answers 404 to `/metrics`.**

### Load tests

- `load/*.js`, run by `npm run load [login|balance|submission|gateway-overhead]` in a `grafana/k6` container on the backend network; summaries are written to `reports/load/`. The submission script restarts fake-sefaz with a 5 s latency, and puts it back afterwards.

## Requirements covered

| ID       | Test(s)                                                                                                                                                                                                                                                                                                                 |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| FR-GW05  | `application/compose-home.spec.ts`, `test/gateway-bff.int-spec.ts` (the three sections from real HTTP services; 401 and 403 without calling them), `infra/observability.e2e-spec.ts`                                                                                                                                    |
| FR-GW06  | `application/compose-home.spec.ts` (each failure, every section at once, an open breaker), `test/gateway-bff.int-spec.ts` (an unreachable wallet; a section slower than its timeout), `infra/observability.e2e-spec.ts` (the wallet container stopped → 200, the balance flagged; started again → available)            |
| FR-GW07  | `domain/api-docs.spec.ts`, `application/aggregate-docs.spec.ts`, `test/gateway-bff.int-spec.ts` (the merged document, a service unavailable, the Swagger UI), `infra/observability.e2e-spec.ts` (every service through the edge)                                                                                        |
| NFR-G16  | `libs/observability/src/observability.spec.ts`, `libs/messaging/src/trace-context.spec.ts`, `libs/messaging/src/messaging.int-spec.ts` (one trace from the outbox write to the consumer), `libs/http/src/correlation-id.middleware.spec.ts`, `libs/logger/src/create-logger.spec.ts`, `infra/observability.e2e-spec.ts` |
| NFR-G17  | `libs/observability/src/observability.spec.ts`, `application/upstream-calls.spec.ts`, `test/gateway-bff.int-spec.ts`, `apps/purchases/test/purchases-flow.int-spec.ts` and `apps/rewards/test/saga.int-spec.ts` (the outcomes counted), `infra/observability.e2e-spec.ts` (Prometheus scrapes, queue depth, Grafana)    |
| NFR-G19  | `libs/http/src/graceful-shutdown.spec.ts` (a request in flight completes; the deadline), `infra/graceful-shutdown.e2e-spec.ts` (the gateway container, SIGTERM during a 3 s request), `infra/observability.e2e-spec.ts` (the wallet stops with exit 0)                                                                  |
| NFR-GW05 | `test/gateway-bff.int-spec.ts` (the overhead histogram), and the k6 measurement below                                                                                                                                                                                                                                   |
| NFR-PU04 | `apps/purchases/test/purchases-flow.int-spec.ts` (since Phase 4), and the k6 measurement below                                                                                                                                                                                                                          |

Paths under `domain/`, `application/` and `test/` are the gateway's (`apps/gateway/src`, `apps/gateway/test`). The login and balance targets of Phases 1 and 5 are measured with k6 under "Measured results"; no test asserts them.

## Technical decisions

- [ADR 0020 — Observability, the customer home BFF, aggregated docs and graceful shutdown](../../adr/0020-observability-bff-and-shutdown.md): the trace through the outbox, the metrics and their labels, the telemetry network and Grafana behind the edge, the home's degradation, the docs merge, the shutdown order and deadline, and where each load target is measured.

## How to run and test

```powershell
npm run setup
npm run test:unit
npm run test:int
npm run test:e2e
npm run test:mutation
npm run req:check
npm run load
```

Grafana is at `https://127.0.0.1:3443` once `setup` has run. Jaeger and Prometheus have no published port: their data is read in Grafana (Explore, with the Jaeger and Prometheus data sources).

## Measured results

- **Load (k6, 60 s each, on the compose stack on a development laptop):**

  | Target                                         | Load                                  | p95                                                             | Median |
  | ---------------------------------------------- | ------------------------------------- | --------------------------------------------------------------- | ------ |
  | NFR-ID05 login < 300 ms                        | 20/s, 50 customers                    | 11.1 ms                                                         | 7.5 ms |
  | NFR-WA04 balance < 50 ms                       | 100/s, 50 customers                   | 1.2 ms                                                          | 0.9 ms |
  | NFR-PU04 submission < 150 ms, SEFAZ taking 5 s | 20/s, 130 customers                   | 9.2 ms                                                          | 4.4 ms |
  | NFR-GW05 gateway overhead < 20 ms              | 40/s through the gateway, 40/s direct | 1.9 ms by the gateway's histogram (2.9 ms vs 1.2 ms end to end) | —      |
  - Login is fast because argon2id runs at the OWASP minimum (19 MiB, 2 iterations) in native code; every one of the 1 201 logins answered 200.
  - The first submission run had 701 refusals: 50 customers cannot submit 1 200 invoices under the 10 a day of FR-PU12. With 130 customers drawn at random, 113 still went past their 10. The script now gives the submissions to the customers in turn; all 1 200 were accepted.

- **Tests:** 1417 unit, 378 integration and 85 E2E, all green.
  - Coverage of the unit run: 98.0% statements, 96.6% branches.
- **Mutation score (Stryker):** 89.5% over everything mutated.
  - Gateway: `ComposeHome`, `UpstreamCalls`, `RequestGuard` and `ForwardRequest` 100%, `AggregateDocs` 97.5%, `api-docs.ts` 95.1%. The three survivors of the merge are equivalent: the method given to the route table, a security scheme every fixture shares, and a check on path members that are not objects.
  - `libs/http`: the graceful shutdown 96.7%; `libs/messaging`: the trace context 93.3%; `libs/observability`: 82.4%, its survivors being the options given to the instrumentations, which only a traced request through a real database shows.
  - The first run left 32 mutants of the merge alive: its spec merged the documents in the `describe` body, while the tests were being collected, before Stryker activates a mutant. Each test now merges its own.
- **Seen failing:**
  - the business metrics in the Purchases and Rewards integration tests, with the counters left unincremented;
  - the new unit tests: tracing never started, a registry failure not passed on, the deadline not disarmed after a failed close, and the home and docs warnings changed;
  - the trace test, with tracing turned off in the wallet only: the wallet's consumer span never arrives;
  - Grafana's Jaeger data source health, against Jaeger 2.23 (`404`), which is why Jaeger is pinned to 2.20;
  - the graceful shutdown unit test, with `close()` not awaited;
  - the home route registered after the proxy's catch-all (the proxy answered it);
  - without the outbox's trace headers, and with the consumer's parent taken from the active span, the messaging trace test.
- **What the stack runs found:**
  - The services' `tsconfig.build.json` did not reference `libs/observability`: the build on the host passed, from the root build order, and the image builds failed.
  - The alert expressions escaped a dot as `\.` inside a PromQL string, which Prometheus refuses; they use `[.]` now.
  - The gateway's per-service label was `service`, which overrode the registry's own `service` label; it is `upstream`.
  - The trace exporter read `OTEL_EXPORTER_OTLP_ENDPOINT` from `process.env` itself, not from what `startTracing` was given; the URL is passed to it now.
  - With every suite building images at once, the two suites that start fake-sefaz missed their 180 s hook again (Phase 6 saw it too); that hook now has 10 minutes, for the image build.

## Known limitations and next steps

- **Jaeger keeps the traces in memory** and Prometheus two days of metrics; logs stay on each container's stdout. A real deployment would add a log store and persistent storage for both.
- **Jaeger is pinned to 2.20** until Grafana's Jaeger data source reads the v3 query API.
- **The load figures are from one machine** with every container on it; they show the targets are far away, not the capacity of a deployment.
- **MongoDB still runs without authentication** (Phase 6); Rewards' database is isolated by the backend network only.
- **The error specs of every service build their errors while the tests are collected,** so their message mutants survive; most of the survivors of the services' application layers are these.
- **Next:** the `v1.0.0` release on `main`, then Phase 8 — the P2 features.
