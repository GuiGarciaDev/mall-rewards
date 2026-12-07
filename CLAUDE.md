# Mall Rewards

Loyalty platform for shopping malls built as NestJS/TypeScript microservices in an npm workspaces monorepo. Portfolio project: runs locally with Docker, no external accounts and no production deploy.

- Requirements: `docs/requirements.md` (IDs such as `FR-PU08`)
- Phased plan: `docs/implementation-plan.md`
- Decisions: `docs/adr/`
- Report for each phase: `docs/phases/phase-NN-name/README.md`

## Code conventions

- Everything in the repository is in English: code, names, commit messages and documentation.
- No unnecessary comments. Only comment the _why_ of something non-obvious; never describe what the code does.
- Clean Architecture per service: `src/domain`, `src/application`, `src/infra`. The domain does not import NestJS, Prisma, Mongoose or messaging libraries.
- Each service has a multi-stage `apps/<service>/Dockerfile` (non-root, healthcheck); a new workspace must be added to the `manifests` stage of every Dockerfile (ADR 0010).
- No service accesses another service's database. Data from another context arrives through events or APIs.
- Message contracts only in `libs/contracts`. Business rules never go into `libs/`.
- Money in cents (integer); integer points; dates in UTC.
- `Clock` and `IdGenerator` are always injected, never `new Date()` or `randomUUID()` directly in the domain or application layers.

## Tests

Follow the "Testing strategy against false positives" section of the plan. In short:

- Tests ship in the same PR as the code. A test name starts with the requirement ID when it covers one.
- Suffixes: `*.spec.ts` (unit), `*.int-spec.ts` (integration with Testcontainers), `*.e2e-spec.ts` (full stack).
- Mock only ports, only in unit tests. Integration uses real infrastructure.
- Assert observable state (database, queue, full response); `toHaveBeenCalled` never on its own.
- No `sleep`: use `eventually` from `libs/testing`.
- Boundaries tested on both sides; concurrency tested with real simultaneous requests.
- Every new test must be seen failing before it passes.

## Commands

- Always run tests through the scripts (`npm run test:unit`, `test:int`, `test:e2e`), never with `npx jest` directly: the scripts pass `--experimental-vm-modules`, without which the MongoDB driver fails inside Jest (ADR 0005).
- `npm run setup` generates the Identity signing key into `.env` and the local CA and edge certificate into `keys/edge/`, then starts the whole stack in compose as it would be deployed: the infrastructure without published ports, the `identity-migrate` and `identity-seed` jobs, `identity`, `gateway` and the Nginx `edge` proxy, the only published ports (`https://127.0.0.1:8443`; HTTP on 8080 only redirects). `test:e2e` depends on it and trusts `keys/edge/ca.crt`; never disable certificate verification in tests. `npm run infra:up` starts the infrastructure alone with `docker-compose.dev.yml`, which publishes its ports on `127.0.0.1`.
- The Prisma client is generated on `npm install` (`npm run prisma:generate`) into `apps/*/src/infra/prisma/generated`, which is not versioned.
- Services on the host: `npm run infra:up`, `npm run identity:migrate`, `npm run build`, then `npm run identity:start` / `gateway:start` (read `.env`). Nest needs decorator metadata, so services do not run through `tsx`.
- `npm run identity:rotate-key` rotates the signing keys in `.env` (active, next, retired; `--discard-current` after a compromise); follow `docs/runbooks/` for the restarts.
- `npm run test:mutation` runs Stryker on every mutant except the static ones; `npm run test:mutation:changed [base]` only on the files changed since `base` (default `origin/develop`), which is what pull requests run; `npm run test:mutation:full` includes static mutants and runs nightly on `develop`, on pushes to `main` and on demand (`mutation.yml`, ADR 0005).
- `npm run req:check` checks that the IDs declared in the phase READMEs have tests.
- `npm run readme:assets [architecture|terminals|load|screenshots]` regenerates the images of the root README into `docs/assets/`; `screenshots` needs the stack from `npm run setup` with some traffic, `load` reads `reports/load/`. `npm run readme:record -- <cast> <title> <command>` records a terminal run into `docs/assets/casts/`.
- Before finishing a phase: `format:check`, `lint`, `typecheck`, `build`, the three test levels, `test:mutation` and `req:check`.

## Workflow

- Gitflow: `feature/phase-NN-name` → PR into `develop`. Conventional Commits.
- A phase is only finished when the plan's definition of done is met and the phase README is written.
