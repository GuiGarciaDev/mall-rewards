# ADR 0020 — Observability, the customer home BFF, aggregated docs and graceful shutdown

- **Status:** accepted
- **Date:** 2026-12-06
- **Extends:** ADR 0009 (gateway), ADR 0012 (edge and the compose stack), ADR 0015 (outbox and messaging)

## Context

Phase 7 makes the platform observable and adds the gateway's own features. The requirements leave open:

- how a trace crosses the outbox, where the message is published later by another loop and not inside the request that wrote it (NFR-G16);
- which metrics each service exposes, how they are labelled, and how Prometheus and Grafana reach them without widening the network isolation of NFR-G29 (NFR-G17);
- how the home page asks three services at once and degrades section by section (FR-GW05, FR-GW06);
- how one `/docs` describes services that each own their OpenAPI document (FR-GW07);
- what "within 10 s of SIGTERM" means for a process with HTTP servers, consumers and relays (NFR-G19);
- how the p95 targets are measured without measuring the rate limits instead.

## Decision

### Tracing (NFR-G16)

- **The OpenTelemetry Node SDK with OTLP over HTTP to Jaeger.** `libs/observability` starts it from each service's `tracing.ts`, imported first by `main.ts`, so http, express, pg, ioredis, mongodb and undici are patched before they load. Without `OTEL_EXPORTER_OTLP_ENDPOINT` nothing is registered and the API stays a no-op: the unit and integration suites, and a service on the host, trace nothing.
- **Database, Redis and outgoing HTTP spans need a parent.** The relays, the timeout job and the health checks poll all the time; their queries would bury the traces that matter.
- **`/health` and `/metrics` are not traced.**
- **The trace crosses the outbox in the message headers.** `EventOutboxWriter` stores the W3C `traceparent` of the active span with the outbox row; the relay's `ConfirmPublisher` opens a `PRODUCER` span whose parent is that context (there is no active span in the relay loop), and injects its own context into the AMQP headers. The consumer opens a `CONSUMER` span from the headers, so whatever the handler writes to its own outbox carries the same trace on. One invoice submission is one trace: the gateway's request, Purchases' request and outbox write, the validation consumer, `PurchaseApproved`, and the Wallet's consumer.
- **The correlation id is a span attribute** (`mall.correlation_id`), and the logger adds `traceId` and `spanId` to every line written inside a span. A client's `X-Correlation-Id` finds its trace in Jaeger.

### Metrics (NFR-G17)

- **`prom-client`, one registry per application instance**, with a default `service` label. A registry per instance keeps the tests that create several apps in one process apart.
- **RED metrics by route pattern:** `http_server_request_duration_seconds{method,route,status_code}`, the route being Express's pattern (`/purchases/:id`), never the path, so ids never become series. An unmatched path is `UNMATCHED`.
- **Gateway metrics:** `gateway_upstream_request_duration_seconds{upstream,outcome}`, `gateway_circuit_state{upstream,state}`, and `gateway_proxy_overhead_seconds`, the time of a proxied request less the time the service took. The label is `upstream`, not `service`, which is already the registry's own.
- **Business metrics:** `purchases_validations_total{outcome}` (the status the validation moved the purchase to) and `rewards_redemptions_settled_total{outcome}` (`issued`, `insufficient_balance`, `timeout`, `reversed`). **Queue depth comes from RabbitMQ's own Prometheus plugin**, enabled in the image: per-queue series from `/metrics/detailed?family=queue_coarse_metrics`, nothing to maintain in the services.
- **`/metrics` is on each service's own port, answered before Nest's routing**, and the edge proxy returns 404 for it: only Prometheus, on the backend network, reads it.
- **Alerts as code** (`infra/prometheus/alerts.yml`): a service down, an open circuit, a 5xx ratio above 5 %, the gateway overhead above its target, messages in a DLQ, a backlog that does not drain.

### Topology

- **Jaeger and Prometheus are on the backend network** (they reach the services) **and on a new internal `telemetry` network. Grafana is on `edge` and `telemetry`, never on `backend`.** The gateway is still the only container on both `edge` and `backend` (NFR-G29), and Grafana can read the two telemetry stores and nothing else.
- **Grafana is served by the edge proxy on a listener of its own** (`EDGE_GRAFANA_PUBLISHED_PORT`, 3443 by default), with the edge certificate and its own login. The operators' interface never shares a host and port with the public API. Jaeger's interface is reached through Grafana's Jaeger data source.
- **Data sources and dashboards are provisioned from the repository** (`infra/grafana`): "Services" (traffic, errors, latency by service and route, gateway overhead, circuits, event loop, memory, CPU) and "Business" (submissions, validations, redemptions, logins, queues, DLQs, firing alerts). Grafana makes no calls outside the stack: no usage reports, update checks, news or plugin downloads.

### The customer home (FR-GW05, FR-GW06)

- **`GET /api/me/home` is the gateway's own route**, registered before the proxy's catch-all. It goes through the same `RequestGuard` as the proxy (token, revocation, the client's rate limit) and counts as one request of the customer; only a `CUSTOMER` has a home (403 otherwise).
- **The three sections are asked for at once, with the customer's own token and correlation id:** `/wallet/me`, the first page of 5 of `/purchases`, the first page of 5 of `/rewards/catalog` (cheapest first: what can be redeemed soonest). Each service still authorizes the request itself; the gateway adds no privilege.
- **Each section is `{ available: true, data }` or `{ available: false }`.** A section fails alone: a timeout (`GATEWAY_HOME_SECTION_TIMEOUT_MS`, 2 s, shorter than the proxy's), a status other than 200, or an answer of the wrong shape. The page is 200 even when every section is unavailable.
- **The circuit breakers are shared** with the proxy and the docs (`UpstreamCalls`): with the wallet's circuit open, the balance is flagged without calling it.

### Aggregated documentation (FR-GW07)

- **The gateway reads each service's `/docs/json` when `/docs` is asked for, and caches a complete document for a minute.** A document with a service missing is built again on the next request, and lists the missing services in `x-unavailable-services`.
- **The merge (`mergeApiDocuments`, in the gateway's domain) rewrites paths to the ones the gateway serves** (`/purchases` → `/api/purchases`), drops the paths the gateway does not route to that service (identity's `/internal`), **namespaces schemas by service** (`purchases.PurchaseResponse`) and rewrites every `$ref` to match, prefixes operation ids with the service, and keeps one copy of each tag and security scheme. The gateway's own routes come first.
- **Swagger's `patchDocumentOnRequest`** serves the merged document at `/docs/json` and the Swagger UI at `/docs`.

### Graceful shutdown (NFR-G19)

- **`installGracefulShutdown`** in `libs/http` replaces Nest's shutdown hooks: on the first SIGTERM or SIGINT it closes the application, then flushes the spans, then exits 0. Closing the application closes the HTTP server, which stops accepting connections and waits for the requests in flight; Nest's `onApplicationShutdown` hooks then stop the consumers (no new deliveries; the one in progress finishes and is acknowledged), the relays and the jobs, and close the connections.
- **A deadline of 9 s exits 1.** Compose and Kubernetes send SIGKILL 10 s after SIGTERM; exiting first, with an error logged, is better than being killed mid-write without a trace of why.
- **A second signal is ignored**: the shutdown already running is the one that matters.

### Load measurements (NFR-GW05, NFR-ID05, NFR-PU04, NFR-WA04)

- **k6 runs in a container on the backend network** (`npm run load`) and calls the services by their compose names. Through the edge, every virtual user is one address, and the edge's and the gateway's per-address limits would be what is measured.
- **Each target is measured where it is defined:** login at Identity, the balance at the Wallet, the submission at Purchases with fake-sefaz answering after 5 s, and the gateway overhead by the gateway's own histogram, while k6 calls the same balance through the gateway and straight at the Wallet.

## Consequences

- A trace survives the outbox, retries included: a message retried after an hour still belongs to the request that wrote it.
- Every service exposes the same RED metrics with the same names, so one dashboard and one set of alerts cover all of them.
- Adding a service to the home or to the docs is one entry in the gateway; the services themselves know nothing of either.
- The services' tests are unchanged by tracing: it is off without an endpoint.
- **Not covered:** logs are not shipped anywhere (they stay on each container's stdout); Prometheus keeps two days; Jaeger keeps traces in memory, lost on restart. In a real deployment those would be a log store, remote storage and Jaeger with a database.
