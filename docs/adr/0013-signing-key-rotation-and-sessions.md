# ADR 0013 — Signing key rotation, bounded sessions and a progressive login delay

- **Status:** accepted
- **Date:** 2026-12-03
- **Supersedes in part:** ADR 0008 (the account lockout and its optimistic locking); extends ADR 0007

## Context

The token review at the end of Phase 2 left three risks for Identity (risks 5, 6 and 8 of the [security hardening plan](../implementation-plan.md#security-hardening-plan)):

- **Risk 5:** the signing key could not be rotated, and whoever read `.env` could mint tokens until a redeploy with a new key logged everyone out.
- **Risk 6:** refresh rotation renewed a session for 7 days on every refresh, forever, so a stolen refresh token kept working as long as it was used.
- **Risk 8:** the FR-ID11 lockout let anyone lock a victim out for 15 minutes by failing five logins with their email.

## Decision

### Signing key rotation: active, next and retired keys

Identity holds three kinds of key (NFR-ID06):

- **Active:** `IDENTITY_JWT_PRIVATE_KEY`. It signs every token.
- **Next:** `IDENTITY_JWT_NEXT_PRIVATE_KEY`. It is published in the JWKS but signs nothing yet.
- **Retired:** `IDENTITY_JWT_RETIRED_PUBLIC_KEYS`, public keys with the time they retired.

`npm run identity:rotate-key` does three things: the next key becomes active, a new next key is generated, and the old active key is retired.

**Why a next key.** Verifiers cache the JWKS: the gateway's jose client keeps it for 10 minutes, and refetches on an unknown `kid` at most once every 30 seconds. If a new key were published only when it started signing, a verifier that fetched the JWKS within the last 30 s would reject every new token until the cooldown passed. With the next key published one rotation in advance, every verifier already holds the new active key when it turns active. An integration test checks this: the gateway accepts the rotated tokens without fetching the JWKS again. This is how hosted identity providers do it.

**When a retired key goes.** A retired key stays published for one access token lifetime (15 min) plus one JWKS cache period (5 min): 20 minutes. Identity computes the JWKS on each request, so the key disappears on time without a restart, and Identity's own verification stops accepting it at the same moment. The next rotation also removes the key from `.env`.

**Generating keys.** `npm run setup` generates the next key along with the active one, so even the first rotation is seamless. The script validates that every retired `kid` is the RFC 7638 thumbprint of its key.

**After a compromise.** `--discard-current` drops every key, retired and next included, since they sat in the same `.env`. `revoke-all-sessions.js` ends every session. Whoever read `.env` also had the Redis password and could have written sessions of their own. Both are run from the [compromise runbook](../runbooks/signing-key-compromise.md); the [rotation runbook](../runbooks/signing-key-rotation.md) covers the planned case.

### Absolute session lifetime

Each session records when it started. A rotation gives the refresh token the smaller of its 7-day TTL and the time left until 30 days after the start (`SESSION_MAX_LIFETIME_SECONDS`), so no refresh keeps a session past 30 days, and the Redis TTL follows the same expiry (NFR-ID07).

### Sessions API and the `sid` claim

Each session has a public **session id**, separate from the refresh token family id. Access tokens carry it as `sid`.

- `GET /auth/sessions` lists the caller's sessions, with creation time, last use and user agent, flagging the one of the current token.
- `DELETE /auth/sessions/{id}` ends one of them. Another user's session answers 404, like a session that does not exist (FR-ID14).

**Why a separate session id.** The family id stays only inside the refresh token. Logout revokes by family id, so if the family id were the public id, a service that saw a `sid` could log the user out. Phase 4 builds the rest of FR-ID15 on `sid`.

### Progressive delay instead of the lockout

FR-ID11 is revised. The delay is counted per login email, not per account:

- The first three consecutive failures cost nothing.
- After that, the next attempt waits 1 s, then 2 s, 4 s and so on, up to 60 s.
- An attempt during the wait gets 429 with `Retry-After`, and the password is not checked.
- Whoever waits out the delay gets their attempt checked: the account is never blocked.
- A success clears the count. The count is forgotten 15 minutes after the last attempt.

**Counted before the check.** Each attempt is counted before the password is checked, as if it were going to fail, through a compare-and-swap in Redis. That is what keeps simultaneous attempts from all passing through one open slot: of 10 simultaneous wrong passwords, exactly 3 are checked.

**Why per email.** The key is a SHA-256 of the normalized email, whether or not an account has it. An email without an account is delayed exactly like one with an account, so the delay does not reveal which emails exist (NFR-ID04), and Redis never holds the email itself.

**Stored in Redis, not in `users`.** The count lives in Identity's Redis, which never evicts (NFR-G31). The `users` table loses `failed_login_attempts`, `locked_until` and `version`, which only served the lockout.

## Alternatives considered

- **Refetch on an unknown `kid` alone,** as first planned: simpler, but each rotation would open a window of up to 30 s in which verifiers reject new tokens.
- **Keeping the lockout:** it stops a botnet that rotates IP addresses, but turns every known email into a way to deny service to its owner. The delay still slows a botnet to about one guess per minute per email, on top of the per-IP limits of the gateway and the edge.
- **A delay per account:** it would answer differently for emails with and without an account, revealing which exist.
- **Sleeping on the server instead of answering 429:** holds a connection for up to a minute per attempt, which an attacker could use to exhaust the server.
- **Refresh token binding (DPoP):** binds a refresh token to a key the client holds, so a stolen token is useless elsewhere. It needs key management in every client, and the project's only client, a browser frontend, has none yet. The absolute lifetime, rotation with reuse detection and the sessions API cover the stolen token instead.

## Consequences

- A rotation needs a restart of Identity within 5 minutes of running the script, and at least 20 minutes between rotations; the runbook says why.
- An attacker who keeps failing logins with a victim's email holds them to one attempt per minute, and can race them for the slot when the wait ends. That is the accepted cost of never blocking the account.
- Sessions stored before this phase have no start time; Identity treats them as missing, and their users sign in again once.
- Access tokens of an ended session stay valid until they expire, up to 15 minutes. Phase 4 adds the gateway denylist fed by `sid` (NFR-GW08).
