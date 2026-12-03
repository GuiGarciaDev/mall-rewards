# ADR 0010 — Container images and the signing key in the environment

- **Status:** accepted
- **Date:** 2026-12-01

## Context

From Phase 2 on, Identity and the gateway run in compose, built from multi-stage Dockerfiles, as a non-root user, with a healthcheck (NFR-G24). The repository is an npm workspaces monorepo, so a service image needs the service, the libraries it uses and their production dependencies, and nothing else.

Phase 1 read the JWT signing key from a file (`keys/identity/jwt-private.pem`, mode 0600). Mounted into a container that runs as `node` (uid 1000), that file is unreadable on Linux whenever the host user has another uid, as on the GitHub runner. NFR-G12 also asks for secrets in environment variables only.

## Decision

**One Dockerfile per service** (`apps/<service>/Dockerfile`), built from the repository root, with four stages:

1. `manifests`: the root and workspace `package.json` files and the lockfile, so dependency layers are cached until a manifest changes.
2. `build`: `npm ci`, Prisma client generation where needed, and `tsc -b` of the service, which also builds the libraries it references.
3. `production-dependencies`: production dependencies only. npm installs the dependencies of every workspace it finds, whatever `--workspace` says, so the stage first deletes the manifests of the other workspaces (`libs/testing` would bring testcontainers) and the root dev dependencies. It installs with `--legacy-peer-deps`, because `@prisma/client` declares the Prisma CLI and TypeScript as peers; every peer needed at runtime is a direct dependency. Versions still come from `package-lock.json`.
4. Runtime: `node:26-alpine`, the compiled `dist` folders and those dependencies, `USER node`, and a `HEALTHCHECK` that calls `/health/ready` with Node's own `fetch`, so the image needs no curl or wget.

**The signing key is an environment variable**, `IDENTITY_JWT_PRIVATE_KEY`, holding the base64 of the PEM: a single line for `.env` and for the container environment. `npm run setup` generates it into `.env` (reusing the Phase 1 key file when it exists, so tokens already issued stay valid). This supersedes the key-file part of ADR 0007.

**Compose** runs `identity` and `gateway` next to the infrastructure. Only the gateway publishes a port, bound to `127.0.0.1` (`GATEWAY_PUBLISHED_PORT`, 8080 by default). `npm run setup` starts the infrastructure, applies the migrations, seeds the admin, then builds and starts both services and waits for their healthchecks. `npm run infra:up` starts the infrastructure alone, for running services on the host.

The Prisma generator now sets `importFileExtension = "js"`: it was inferred from the `tsconfig.json` present at generation time, which the image build does not copy, and the generated client then imported `.ts` files.

## Alternatives considered

- **A mounted key file with a matching uid** (`user: ${UID}` in compose): depends on the host, and on Docker Desktop the uid is not even meaningful.
- **Compose `secrets`:** without Swarm they are bind mounts, with the same ownership problem.
- **One generic Dockerfile with a `SERVICE` build argument:** less repetition, but each service needs different steps (Prisma generation, its own port and libraries), which would turn into conditionals in the Dockerfile.

## Consequences

- `npm run setup` now builds two images, which adds about a minute on a cold cache.
- The infrastructure ports stay bound to `127.0.0.1` for development tools and for running services on the host; no application service other than the gateway publishes one.
- Adding a workspace means adding its `package.json` to the `manifests` stage of every Dockerfile, and deleting it in `production-dependencies` when the service does not use it.
