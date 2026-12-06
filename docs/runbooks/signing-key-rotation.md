# Runbook — planned rotation of the access token signing key

Identity signs access tokens with the key in `IDENTITY_JWT_PRIVATE_KEY` and publishes three kinds of key in its JWKS (NFR-ID06, [ADR 0013](../adr/0013-signing-key-rotation-and-sessions.md)):

| Key     | Variable                           | Signs tokens | Published                                                                        |
| ------- | ---------------------------------- | ------------ | -------------------------------------------------------------------------------- |
| Active  | `IDENTITY_JWT_PRIVATE_KEY`         | yes          | yes                                                                              |
| Next    | `IDENTITY_JWT_NEXT_PRIVATE_KEY`    | no           | yes, so every verifier already caches it when it turns active                    |
| Retired | `IDENTITY_JWT_RETIRED_PUBLIC_KEYS` | no           | for 20 minutes after it retired: 15 of access token lifetime and 5 of JWKS cache |

A rotation makes the next key active, generates a new next key and retires the old active key. No token is rejected at any point: tokens signed before the rotation verify with the retired key until they expire, and tokens signed after it verify with a key every verifier already holds.

## When

- On a schedule (every 90 days is a sensible default for a deployment).
- Whenever someone who could read `.env` leaves the team, as a precaution.
- If the key may have leaked, use the [compromise runbook](signing-key-compromise.md) instead: this one keeps the old key valid for 20 more minutes.

Leave at least 20 minutes between two rotations. The new next key is published only from the restart onwards, and a verifier keeps its copy of the JWKS for up to 10 minutes (the gateway's cache); a second rotation sooner could activate a key some verifier has not fetched yet.

## Steps

1. Rotate the keys in `.env`:

   ```bash
   npm run identity:rotate-key
   ```

   The script removes retired keys whose 20 minutes have passed and records the old active key as retired now.

2. Restart Identity right away, within 5 minutes. The retired key is kept for 20 minutes counted from step 1, and Identity keeps signing with the old key until it restarts; tokens signed in that time need the old key for 15 minutes after the restart.

   ```bash
   docker compose up --detach --wait identity
   ```

   Compose recreates the container because its environment changed. Nothing else restarts: the gateway already holds the new active key.

3. Check:

   ```bash
   curl -s --cacert keys/edge/ca.crt https://127.0.0.1:8443/.well-known/jwks.json
   ```

   The JWKS lists three keys: the new active key, the new next key and the retired key. A new login returns a token whose header `kid` is the second key of the JWKS from before the rotation.

4. Nothing else is needed afterwards. Identity stops publishing the retired key 20 minutes after step 1 without a restart, and the next rotation removes it from `.env`.

## If something goes wrong

- **Identity does not start:** `docker compose logs identity` names the invalid variable. Restoring the previous `.env` and restarting puts back the old keys; tokens signed by the new key in the meantime stop working, and their users sign in again.
- **Tokens rejected with 401 after the rotation:** check that the `kid` of the rejected token is in the JWKS. If it is not, the restart came more than 5 minutes after step 1: those users sign in again, nothing else is affected.
