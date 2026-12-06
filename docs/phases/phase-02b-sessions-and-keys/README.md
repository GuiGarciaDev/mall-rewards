# Phase 02B — Sessions and signing keys

This phase handles the Identity risks of the [security hardening plan](../../implementation-plan.md#security-hardening-plan):

- **Risk 5:** a signing key that could not be rotated.
- **Risk 6:** sessions that refresh forever.
- **Risk 8:** a lockout anyone could trigger against a victim.

## What was implemented

### Signing key rotation (NFR-ID06)

- Identity publishes three kinds of key in its JWKS, computed on each request:
  - the **active** key, which signs every token;
  - the **next** key (`IDENTITY_JWT_NEXT_PRIVATE_KEY`), published before it signs anything;
  - the **retired** keys (`IDENTITY_JWT_RETIRED_PUBLIC_KEYS`), each kept for 20 minutes after it retired: 15 of access token lifetime and 5 of JWKS cache.

  Identity's own token checks use the same set, so a retired key stops working everywhere at the same moment.

- `npm run identity:rotate-key` (`scripts/rotate-identity-key.ts`) makes the next key active, generates a new next key and retires the old active key. It also drops retired keys whose time has passed. `--env-file` points it at another file, and `--discard-current` drops every key after a compromise.
- `npm run setup` generates the next key along with the active one, so even the first rotation is seamless.
- `apps/identity/src/revoke-all-sessions.ts` ends every session in Identity's Redis. It runs inside the container (`docker compose exec -T identity node apps/identity/dist/revoke-all-sessions.js`) or on the host (`npm run identity:revoke-all-sessions`).
- Runbooks: [planned rotation](../../runbooks/signing-key-rotation.md) and [compromised key](../../runbooks/signing-key-compromise.md).

### Sessions (NFR-ID07, FR-ID14)

- A session records its start, last use and the user agent of the login, cleaned of control characters and cut to 256 characters.
- Each refresh gives the token the smaller of 7 days and the time left until 30 days after the start (`SESSION_MAX_LIFETIME_SECONDS`), in the domain and in the Redis TTL.
- Each session has a public **session id**, separate from the refresh token family id. Access tokens carry it in the `sid` claim, which `libs/auth` now reads (`AuthenticatedUser.sessionId`).
- `GET /auth/sessions` lists the caller's sessions, most recently used first, and flags the one of the current token.
- `DELETE /auth/sessions/{id}` ends one of them. It answers 404 for another user's session and 400 for an id that is not a UUID.

### Progressive login delay (FR-ID11 revised)

- `LoginThrottle` (domain) works per login email:
  - three failures are free;
  - then the next attempt waits 1 s, 2 s, 4 s and so on, up to 60 s;
  - the count is forgotten 15 minutes after the last attempt.
- `Login` counts the attempt before checking the password, through `LoginAttemptStore.replace`, a compare-and-swap. A success clears the count, and an attempt during the wait gets 429 with `Retry-After`.
- `RedisLoginAttemptStore` keys the count by a SHA-256 of the normalized email, so an email without an account is delayed the same way and Redis never holds an email.
- Migration `20261203000000_replace_lockout_with_login_delay` drops `failed_login_attempts`, `locked_until` and `version` from `users`.

## Requirements covered

| ID       | Test(s)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| NFR-ID06 | `infra/jwt/key-set.spec.ts` (active, next and retired published; retention 20 min − 1 ms vs 20 min; encoding; forged `kid` rejected), `infra/jwt/key-rotation.spec.ts`, `infra/config.spec.ts`, `scripts/env-sync.spec.ts`, `test/identity-app.int-spec.ts` (old token accepted after a restart with new keys, rejected once its key retires), `gateway.int-spec.ts` (the pre-published key is accepted without a new JWKS fetch), the session store contract and its Redis test (every session ended, over several SCAN batches), `test/key-rotation.e2e-spec.ts` (script, Identity restart, old and new token through the gateway; the compromise command ends every session), `test/identity.e2e-spec.ts` |
| NFR-ID07 | `domain/refresh-session.spec.ts` (30 days − 1 ms vs 30 days, TTL capped by the time left), `application/use-cases.spec.ts`, `redis-refresh-session.store.int-spec.ts` (Redis TTL capped), `test/identity-app.int-spec.ts` (a session refreshed every 6 days fails at 30 days)                                                                                                                                                                                                                                                                                                                                                                                                                                |
| FR-ID14  | `domain/refresh-session.spec.ts` (user agent), `application/use-cases.spec.ts` (order, current flag, expiry boundary, another user's session), the session store contract (listing in memory and in Redis), `libs/auth/src/jwt-verifier.spec.ts` (`sid`), `test/identity-app.int-spec.ts` (list with user agents and the current flag; A cannot see or end B's session, which keeps working; an ended session cannot refresh), `test/identity.e2e-spec.ts` (user agent through the edge and the gateway)                                                                                                                                                                                                     |
| FR-ID11  | `domain/login-throttle.spec.ts` (each delay, 1 ms before and at the end of the wait, the cap, forgetting at 15 min − 1 ms vs 15 min), `application/use-cases.spec.ts` (free failures, never blocked, refused attempts not counted, lost races), the login attempt store contract (in memory and Redis), `test/identity-app.int-spec.ts` (429 with `Retry-After`, then 200; 10 simultaneous wrong passwords → exactly 3 checked; no email in Redis)                                                                                                                                                                                                                                                           |
| NFR-ID04 | `application/use-cases.spec.ts` and `test/identity-app.int-spec.ts`: an email without an account is delayed with the same answer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

Paths without a prefix are under `apps/identity/src/`; `test/` is `apps/identity/test/`; `gateway.int-spec.ts` is `apps/gateway/test/gateway.int-spec.ts`.

## Technical decisions

[ADR 0013 — Signing key rotation, bounded sessions and a progressive login delay](../../adr/0013-signing-key-rotation-and-sessions.md) supersedes the lockout of ADR 0008 and extends ADR 0007. It explains:

- why the next key is published in advance instead of relying on jose refetching on an unknown `kid` (a 30 s window per rotation);
- why the delay is keyed by email and answered with 429 instead of a server-side sleep;
- why the session id is not the family id;
- why DPoP was not adopted.

Smaller decisions:

- The rotation script edits `.env` only; restarting Identity stays a separate, explicit step in the runbook.
- After 10 lost compare-and-swap races in a row, a login is told to wait 1 s instead of having its password checked.
- Sessions stored before this phase lack a start time, so Identity treats them as missing.

## How to run and test

```bash
npm run setup                    # now also generates IDENTITY_JWT_NEXT_PRIVATE_KEY
curl -s --cacert keys/edge/ca.crt https://127.0.0.1:8443/.well-known/jwks.json   # active and next keys
npm run identity:rotate-key      # then: docker compose up --detach --wait identity
npm run test:unit
npm run test:int
npm run test:e2e                 # rotates on a copy of .env and restores identity afterwards
npm run test:mutation
npm run req:check
```

## Measured results

| Metric            | Result                                                 |
| ----------------- | ------------------------------------------------------ |
| Unit tests        | 548 (479 at the end of Phase 2A)                       |
| Integration tests | 153 (131)                                              |
| E2E tests         | 52 (49)                                                |
| Coverage (unit)   | 97.14% statements · 96.33% branches · 99.14% functions |
| Mutation score    | 90.23% overall, Identity 91.64% (break threshold 80)   |

### How the tests were validated against false positives

Most new tests passed on their first run, because they were written with the code. Each guarantee was then broken on purpose, and the expected tests went red:

| Sabotage                                                                                                | Tests that failed                                                           |
| ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Session lifetime counted from the last refresh instead of the start                                     | 5 unit (`NFR-ID07`)                                                         |
| Current session never flagged; list in the wrong order; expired session listed                          | 1 unit each (`FR-ID14`)                                                     |
| Revoking any session of the store instead of the caller's                                               | 2 unit (`FR-ID14`)                                                          |
| No `sid` claim; user agent not passed from the request                                                  | 3 and 2 integration (`FR-ID14`)                                             |
| Rotation keeps the old `lastUsedAt`; expired families listed                                            | 6 and 1 integration (Redis store)                                           |
| Retired keys never dropped                                                                              | 1 unit, 1 integration (`NFR-ID06`)                                          |
| Next key not published; rotation ignores the next key; compromise keeps retired keys; `kid` not checked | 1 unit each (`NFR-ID06`)                                                    |
| The gateway's JWKS without the pre-published key                                                        | `NFR-ID06: after a rotation, accepts tokens of the pre-published next key…` |
| Revoking every session skips batches of fewer than 600 keys                                             | 2 integration                                                               |
| Identity restarted without the retired key                                                              | the rotation E2E test (old token: 401)                                      |
| The compromise command replaced by a no-op                                                              | the compromise E2E test (refresh: 200)                                      |
| Four free failures instead of three                                                                     | 8 unit (`FR-ID11`)                                                          |
| Attempt not counted before the password check                                                           | 7 unit (`FR-ID11`)                                                          |
| Success does not clear the count; email not normalized for the key                                      | 1 unit each (`FR-ID11`)                                                     |
| Compare-and-swap that ignores the stored state, or lets two first claims in                             | 3 integration each (contract and 10 simultaneous logins)                    |
| 429 without `Retry-After`                                                                               | 1 integration (`FR-ID11`)                                                   |

The new files score 100%: `login-throttle.ts`, `refresh-session.ts`, `key-set.ts`, `key-rotation.ts` and `libs/auth` `jwt-verifier.ts`. The first mutation run left three of their mutants alive: a session list in insertion order, a malformed email not normalized for the delay key, and a `kid` that was not a string. Each got a test that fails on that mutant. The one new survivor left in `use-cases.ts` swaps `toLowerCase` for `toUpperCase` in the delay key, which is equivalent.

### Problems found and fixed

- The session store contracts used a fixed date, 2026-12-01. Redis expires keys at the times they carry, so the new login attempt contract (15 minutes) failed at once, and the refresh session contract (7 days) would have started failing on 2026-12-08. Both now start from the current time.
- Relying on jose refetching the JWKS on an unknown `kid`, as first planned, would have rejected new tokens for up to 30 s after each rotation on any verifier that had fetched recently. Pre-publishing the next key removes the window.

## Known limitations and next steps

- Ending a session, logging out or detecting reuse does not end the access tokens already issued: they stay valid for up to 15 minutes. Phase 4 adds the revocation events and the gateway denylist on `sid` (FR-ID15, NFR-GW08).
- An attacker who keeps failing logins with a victim's email holds them to one attempt a minute and can race them for each slot. That is the price of never blocking the account; the per-IP limits of the gateway and the edge limit the attacker's rate.
- Credential stuffing from a botnet passes every limit: each IP stays under the gateway's 10 logins a minute, and each email from a leaked list is tried once, within its 3 free failures. Every attempt that passes costs a full Argon2 verify, including unknown emails, which hash a dummy so response times reveal nothing. Nothing caps the hashing as a whole, so enough bots fill the Argon2 thread pool queue until real logins time out. The fix would be a concurrency limit on the password hasher that answers 503 when its queue is full, plus a global login budget in the gateway.
- A rotation needs Identity restarted within 5 minutes, and rotations at least 20 minutes apart (see the runbook).
- Services added from Phase 3 on verify through the JWKS too, and the compromise runbook lists restarting them.
- **Next:** Phase 3 (Purchases domain and Fake SEFAZ), after decision D1.
