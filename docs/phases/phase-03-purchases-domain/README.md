# Phase 03 — Purchases domain and Fake SEFAZ

This phase builds the rules that decide a purchase and the stand-in for SEFAZ they are checked against. The Purchases service itself (HTTP API, database, queues) comes in Phase 4; here the domain, the validator port and its adapters are finished and tested.

## What was implemented

### Purchases domain (`apps/purchases/src/domain`)

- **`InvoiceKey`** parses the 44-digit NFC-e access key, also in the groups of four printed on the DANFE. It checks the modulo 11 check digit, the state code (27 IBGE codes), the month, model 65 and the emission type (1 normal, 9 offline contingency), and reads the issuer CNPJ, YYMM, series and number.
- **`InvoiceReference`** is what the customer submits: the bare key or the QR code content (layouts 2.00 and 3.00). From the QR code of a contingency invoice it reads the issue day, the answer to decision D1.
- **`Cnpj`** and **`Money`** (integer cents; `fromDecimal` parses SEFAZ's `vNF` digit by digit, without floats).
- **`Purchase`** aggregate with the FR-PU13 state machine: `applyValidation` moves it by a validation decision, `resolveReview` by an admin decision (only from `UNDER_REVIEW`, with a reason). Invalid transitions throw `InvalidStatusTransitionError` and leave the purchase unchanged.
- **`ValidationPolicy`** decides the outcome from the SEFAZ lookup, the store, the customer's CPF, the submission time and the `Clock`'s now:

  | SEFAZ answer | Condition                                                         | Outcome                                                    |
  | ------------ | ----------------------------------------------------------------- | ---------------------------------------------------------- |
  | found        | CNPJ differs from the key's                                       | `UNDER_REVIEW` (`ISSUER_MISMATCH`)                         |
  | found        | issued more than 30 days before the submission                    | `REJECTED` (`ISSUED_OVER_30_DAYS_AGO`)                     |
  | found        | carries a CPF that is not the customer's                          | `REJECTED` (`CPF_MISMATCH`)                                |
  | found        | no store under that CNPJ / store inactive                         | `UNDER_REVIEW` (`STORE_NOT_REGISTERED` / `STORE_INACTIVE`) |
  | found        | otherwise                                                         | `APPROVED` with store, amount and issue date               |
  | not found    | contingency QR code, less than 24h after the end of its issue day | `VALIDATION_DELAYED`                                       |
  | not found    | otherwise                                                         | `REJECTED` (`INVOICE_NOT_FOUND`)                           |
  | unavailable  | within the retry window (48h from the submission, configurable)   | `VALIDATION_DELAYED` (`SEFAZ_UNAVAILABLE`)                 |
  | unavailable  | window over                                                       | `UNDER_REVIEW` (`VALIDATION_WINDOW_EXPIRED`)               |

### SEFAZ port and adapters

- **`InvoiceValidatorPort`** (`application/ports.ts`) answers `found`, `not-found` or `unavailable`, never throws.
- **`HttpFakeSefazValidator`** (`infra/sefaz`): 3 s timeout, 3 requests per lookup with exponential backoff and jitter, circuit breaker per adapter. A 404 is not retried.
- **`InMemoryInvoiceValidator`** (`infra/memory`) for the unit tests of Phase 4. Both adapters pass the same contract suite.
- The circuit breaker moved from the gateway to `libs/kernel`, now that two services use it.

### Fake SEFAZ (`apps/fake-sefaz`, Express)

- `GET /nfce/:accessKey` → `{ accessKey, cnpj, issuedAt, totalAmount, cpf }`, 404 or 400.
- Seed (`src/seed/invoices.json`): one invoice per scenario of FR-PU05 to FR-PU07, dated relative to the start so they never go stale. The key of each is built from its issue date.

  | Scenario                     | Issuer CNPJ          | Issued      | CPF on the invoice |
  | ---------------------------- | -------------------- | ----------- | ------------------ |
  | `approved`                   | `11.222.333/0001-81` | 1 day ago   | none               |
  | `approved-with-customer-cpf` | `11.222.333/0001-81` | 2 days ago  | `529.982.247-25`   |
  | `issued-29-days-ago`         | `11.222.333/0001-81` | 29 days ago | none               |
  | `issued-31-days-ago`         | `11.222.333/0001-81` | 31 days ago | none               |
  | `cpf-mismatch`               | `11.222.333/0001-81` | 1 day ago   | `111.444.777-35`   |
  | `unregistered-store`         | `11.444.777/0001-61` | 1 day ago   | none               |

  Phase 4's store seed registers `11.222.333/0001-81`. The FR-PU08 scenarios come from the `x-fake-scenario` header or the failure rate; FR-PU08b from a contingency key the generator prints, registered later with `POST /_admin/invoices`.

- `x-fake-scenario: timeout | error | slow` (an unknown value is a 400, never ignored); `FAKE_SEFAZ_LATENCY_MS` and `FAKE_SEFAZ_FAILURE_RATE`, plus `FAKE_SEFAZ_SLOW_MS` and `FAKE_SEFAZ_TIMEOUT_MS`.
- `GET /_admin/invoices`, `POST /_admin/invoices`, `GET /_admin/stats` (lookups received), `POST /_admin/reset` (back to the seed, count at zero).
- `npm run generate:invoice-key -- [--count n] [--cnpj digits] [--month YYMM] [--state code] [--contingency]`.
- Multi-stage `apps/fake-sefaz/Dockerfile` (non-root, healthcheck). In compose it is only on the backend network; `docker-compose.dev.yml` publishes it on `127.0.0.1:3100`. `npm run setup` and `npm run infra:up` start it.

## Requirements covered

| ID       | Test(s)                                                                                                                                                                                                                                                                                                                                                                                         |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| FR-PU03  | `domain/invoice-key.spec.ts` (every field, each refusal with a matching check digit, boundaries of month and state, fast-check: every generated key accepted, every single-digit change of a key with check digit ≠ 0 rejected, the check digit 0 blind spot), `domain/invoice-reference.spec.ts`, `test/http-fake-sefaz.validator.int-spec.ts` (keys from the generator in the image accepted) |
| FR-PU05  | `domain/validation-policy.spec.ts` (approval, exactly 30 days, 30 days counted to the submission, inactive store, issuer mismatch), `domain/purchase.spec.ts`                                                                                                                                                                                                                                   |
| FR-PU06  | `domain/validation-policy.spec.ts` (30 days + 1 ms, mismatched vs missing CPF, rejection beats review), `domain/purchase.spec.ts` (reason recorded)                                                                                                                                                                                                                                             |
| FR-PU07  | `domain/validation-policy.spec.ts` (unregistered CNPJ)                                                                                                                                                                                                                                                                                                                                          |
| FR-PU08  | `domain/validation-policy.spec.ts` (48h − 1 ms vs 48h), `test/in-memory-adapters.spec.ts`                                                                                                                                                                                                                                                                                                       |
| FR-PU08b | `domain/validation-policy.spec.ts` (bare key rejected, 24h − 1 ms vs 24h after the day, re-evaluated on each reprocessing, a day not started by the submission), `domain/invoice-reference.spec.ts` (day from QR 2.00 and 3.00, invalid days, leap year), the validator contract                                                                                                                |
| FR-PU13  | `domain/purchase.spec.ts` (the full 5 × 5 matrix: 10 allowed, 15 denied, and the purchase unchanged after a denied one; review only from `UNDER_REVIEW`)                                                                                                                                                                                                                                        |
| NFR-PU01 | the validator contract, run against `InMemoryInvoiceValidator` and against `HttpFakeSefazValidator` with the real fake-sefaz container                                                                                                                                                                                                                                                          |
| NFR-PU02 | `test/http-fake-sefaz.validator.int-spec.ts`: 5xx and timeout → exactly 3 requests in `/_admin/stats`; open circuit → zero requests until the open time passes; slow answer within 3 s used; 404 not retried; unreachable host                                                                                                                                                                  |
| FR-FS01  | `test/fake-sefaz.int-spec.ts` (found, 404, 400)                                                                                                                                                                                                                                                                                                                                                 |
| FR-FS02  | `domain/seed.spec.ts` (relative dates, Brazilian month in the key, the scenarios of the seed file), `test/fake-sefaz.int-spec.ts`                                                                                                                                                                                                                                                               |
| FR-FS03  | `domain/invoice-registry.spec.ts`, `test/fake-sefaz.int-spec.ts` (found after registering, 409, invalid bodies)                                                                                                                                                                                                                                                                                 |
| FR-FS04  | `domain/access-key.spec.ts` (keys computed by the Purchases helper, fast-check), `test/http-fake-sefaz.validator.int-spec.ts` (500 normal and 500 contingency keys from the CLI in the image accepted by `InvoiceKey`)                                                                                                                                                                          |
| NFR-FS01 | `domain/behavior.spec.ts` (failure rate boundaries), `infra/config.spec.ts`, `test/fake-sefaz.int-spec.ts` (latency, failure rate)                                                                                                                                                                                                                                                              |
| NFR-FS02 | `domain/behavior.spec.ts`, `test/fake-sefaz.int-spec.ts` (error, slow, timeout, unknown scenario refused)                                                                                                                                                                                                                                                                                       |
| NFR-FS03 | `domain/invoice-registry.spec.ts`, `test/fake-sefaz.int-spec.ts` (lookups counted, reset to the seed)                                                                                                                                                                                                                                                                                           |
| NFR-FS04 | `infra/containers.e2e-spec.ts` (no published port, port only in the dev override on 127.0.0.1, resolvable from the backend network and not from the edge, non-root, healthy)                                                                                                                                                                                                                    |

Paths under `domain/` and `infra/` are in `apps/purchases/src` or `apps/fake-sefaz/src`; `test/` is the `test` folder of the same app; `infra/containers.e2e-spec.ts` is at the repository root.

## Technical decisions

[ADR 0014 — Invoice validation](../../adr/0014-invoice-validation-rules.md) decides D1 and explains:

- why the issue day comes from the QR code, how the 24h are bounded across Brazil's time zones, and why the QR signature is not checked;
- why the 30 days and the 48h count from the submission;
- what happens to an inactive store and to a CNPJ that differs from the key's;
- why "any single-digit change is rejected" cannot hold for keys with check digit 0;
- the retry, timeout and circuit breaker choices of the adapter.

## How to run and test

```powershell
npm run test:unit
npm run test:int
npm run setup; npm run test:e2e
npm run test:mutation
npm run generate:invoice-key -- --count 3 --contingency
```

The integration tests build the fake-sefaz image from its Dockerfile (once per test file, then cached by Docker). With the stack up through `npm run infra:up`, the fake answers on `http://127.0.0.1:3100`, for example `GET /_admin/invoices`.

## Measured results

- Tests: 785 unit, 188 integration, 58 E2E, all green. Coverage of the unit run: 97.5% statements, 96.8% branches; the new domain folders are held to 90%.
- Mutation score (Stryker): **96.8%** on the Purchases domain (target 85%), **97.1%** on the fake-sefaz domain, 90.2% over everything mutated. The first run left the Purchases domain at 89.2%; the survivors showed real gaps (a CNPJ whose first check digit alone is wrong, text around a formatted CNPJ, a three-digit day, input that starts with digits, error codes never asserted), which now have tests. The mutants still alive are equivalent: anchors on values that are already all digits, `trim` before parsers that strip whitespace anyway, and fallbacks for fields `split` always fills.

## Known limitations and next steps

- **Alphanumeric CNPJ** (Receita Federal, from July 2026) is not accepted yet, neither as a store CNPJ nor inside the access key.
- The QR code signature is not verified (ADR 0014); a forged contingency day can delay one purchase's rejection by about 51 hours at most.
- The circuit breaker lives in memory per adapter instance; each Purchases instance of Phase 4 has its own.
- **Next:** Phase 4 — messaging, the Purchases service (stores, submission, validation worker, delay queue, review), `UserRegistered` and the gateway denylist.
