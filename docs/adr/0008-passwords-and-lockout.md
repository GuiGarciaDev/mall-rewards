# ADR 0008 — Password hashing and account lockout

- **Status:** accepted; the lockout and the optimistic locking are superseded by [ADR 0013](0013-signing-key-rotation-and-sessions.md), which replaces the lockout with a progressive delay
- **Date:** 2026-12-01

## Context

Passwords must be stored with argon2id (NFR-ID01), login errors must not reveal whether an account exists (NFR-ID04), and an account is locked for 15 minutes after 5 failed logins (FR-ID11).

## Decision

- **argon2id** through `@node-rs/argon2` (prebuilt binaries, no install script), with the OWASP minimum parameters: 19 MiB of memory, 2 iterations, parallelism 1. The hash is stored in PHC format, which records the parameters, so they can be raised later without invalidating existing hashes. An integration test verifies the stored hash with Node's own `crypto.argon2`, an independent implementation.
- **Password policy** in the domain: 8 to 128 characters (counted in code points), at least one letter and one digit. The upper bound limits the hashing cost an attacker can impose.
- **Generic error:** wrong password, unknown email, malformed email and locked account all answer `401` with the same body. For an unknown email, a password is still verified against a fixed hash, so the response time does not reveal which emails exist.
- **Lockout** lives in the `User` aggregate: the 5th consecutive failure sets `lockedUntil = now + 15 min`; failures while locked do not count; after the lock expires the count starts over; a successful login clears it. While locked, the password is not even verified.
- **Optimistic locking:** the `users` table has a `version` column, and an update only applies to the version that was read. Concurrent failed logins retry with the fresh row, so parallel attempts cannot overwrite each other's count and bypass the lockout. An integration test sends 10 simultaneous wrong passwords and expects exactly 5 recorded failures and a lock.

## Consequences

- The lockout can be used to lock a victim out for 15 minutes by guessing their email. This is the trade-off accepted by FR-ID11; the per-IP login rate limit of Phase 2 (NFR-GW01) reduces it.
- A locked account answers like a wrong password, so the user is not told why the login fails. Phase 2 can add a notification channel without changing the API.
