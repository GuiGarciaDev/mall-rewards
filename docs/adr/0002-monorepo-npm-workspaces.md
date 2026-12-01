# ADR 0002 — Monorepo with npm workspaces

- **Status:** accepted
- **Date:** 2026-12-01

## Context

The services are independent but share event contracts, test utilities and tool configuration. Keeping one repository per service would multiply the overhead (CI, versions, PRs) in a one-person project.

## Decision

- A single repository with **npm workspaces** (`apps/*` and `libs/*`) and a single `package-lock.json`.
- Internal libraries consumed as packages (`@mall/kernel`, `@mall/testing`) through the workspace symlink, without publishing.
- During development and tests, TypeScript `paths` and Jest `moduleNameMapper` point `@mall/*` to the source code in `libs/*/src`.
- For builds, **TypeScript project references** (`tsc -b`), which compile each library to `dist` in the correct dependency order.
- Each workspace declares its own dependencies; the ESLint rule `import-x/no-extraneous-dependencies` blocks undeclared imports.

## Alternatives considered

- **pnpm:** faster and strict against phantom dependencies. Discarded to avoid switching tools; the lint rule covers the main risk.
- **Nx/Turborepo:** caching and a task graph are useful at a larger scale. They can be adopted later without restructuring the repository.

## Consequences

- A single `npm install` at the root installs everything.
- npm hoisting allows importing undeclared packages; the lint rule is the defense.
- npm 11 blocks install scripts by default. Only `@swc/core` and `esbuild` are allowed in `allowScripts`; optional native builds (`ssh2`, `cpu-features`, `protobufjs`, `@parcel/watcher`) stay denied.
