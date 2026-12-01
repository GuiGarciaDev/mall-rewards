# ADR 0006 — Service stack: NestJS 11, Prisma 7 and jose

- **Status:** accepted
- **Date:** 2026-12-01

## Context

Phase 1 creates the first service. The repository compiles to CommonJS and runs Jest through SWC (ADR 0005). Two of the current packages are published as ES modules only: **NestJS 12** and **jose 6**.

## Decision

- **NestJS 11** (the maintained `legacy` line), not 12. Nest 12 is ESM-only; loading it from Jest's CommonJS module system would mean either transforming all of `node_modules/@nestjs` or moving every test to Jest's experimental ESM mode, which has no `jest.mock` and less mature tooling. Nest 11 receives fixes and works with the current setup unchanged.
- **jose 6** stays on the current version. It is small, has no top-level `await`, and both Node 26 (`require(esm)`) and Jest load it from CommonJS without configuration. It is the only JWT library in the project: Identity signs with it and `libs/auth` verifies with it.
- **Prisma 7** with the `prisma-client` generator and the `@prisma/adapter-pg` driver adapter. The client is generated into `apps/identity/src/infra/prisma/generated` (not versioned) by `npm run prisma:generate`, which runs on `npm install`. Migrations are SQL files under `prisma/migrations`, applied with `prisma migrate deploy`.
- **class-validator** for request DTOs (`ValidationPipe` with `whitelist` and `forbidNonWhitelisted`) and **@nestjs/swagger** to generate the OpenAPI document from the same classes. Zod stays for configuration and, from Phase 4, for message contracts.

## Consequences

- Moving to Nest 12 later requires moving the tests to ESM; nothing in the domain or application layers depends on Nest, so the change is limited to `infra` and the libraries.
- The generated Prisma client imports its own files with the `.js` extension; Jest maps `./x.js` to `./x` so the TypeScript sources are used.
- `migrate dev` is not used, because the service database user cannot create a shadow database. New migrations are written with `prisma migrate diff --from-schema <previous> --to-schema prisma/schema.prisma --script`, and constraints Prisma does not model (`CHECK`) are added to the SQL by hand.
- Prisma 7.10 depends on `effect` 3.20, which has a high-severity advisory. A scoped `overrides` entry pins the patched 3.22.5 so `npm audit --audit-level=high` stays green in CI.
- `@scarf/scarf` (telemetry pulled in by `@nestjs/swagger`) is denied in `allowScripts`; `prisma` and `@prisma/engines` are allowed, since migrations need the schema engine they download.
