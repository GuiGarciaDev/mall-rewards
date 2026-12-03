# Runbook — compromised signing key

Use this when the active signing key, or the `.env` that holds it, may have been read by someone else. Whoever has the key can sign access tokens for any user and any role until no verifier accepts the key any more. Whoever read `.env` also had the Redis password, and could have written sessions of their own into Identity's Redis.

**Expected impact:** every access token and every session stop working. Every user signs in again.

The steps go in this order so the forged tokens are rejected as soon as possible. Do steps 1 to 4 one after the other, without pausing.

## Steps

1. Discard every key and generate new ones. The new active key has never been published, and nothing is kept as retired:

   ```bash
   npm run identity:rotate-key -- --discard-current
   ```

2. Replace the other secrets that were in the same `.env`: database and Redis passwords at least. Until they change, whoever read the file can still reach those stores.

3. Restart Identity. From now on Identity signs with the new key and rejects tokens signed with the old ones:

   ```bash
   docker compose up --detach --wait identity
   ```

4. End every session, including any session written into Redis by someone else:

   ```bash
   docker compose exec -T identity node apps/identity/dist/revoke-all-sessions.js
   ```

   It prints how many sessions it ended. With Identity running on the host instead: `npm run identity:revoke-all-sessions`.

5. Restart the gateway, so it drops its cached JWKS, which still holds the compromised key for up to 10 minutes:

   ```bash
   docker compose up --detach --wait --force-recreate gateway
   ```

   From Phase 3 on, restart every service that verifies tokens through the JWKS the same way.

## Check

- The JWKS lists exactly two keys, and neither `kid` appears in the JWKS from before the incident.
- An access token issued before step 1 gets 401 at `/api/auth/me`.
- A refresh token issued before step 4 gets 401 at `/api/auth/refresh`.
- A new login works and its token verifies.

## Afterwards

- Look in the Identity logs for logins and refreshes you cannot explain between the suspected leak and step 4.
- Record what leaked, how, and when each step ran.
