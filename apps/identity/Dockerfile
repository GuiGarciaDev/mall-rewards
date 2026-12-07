# Build context: the repository root (docker build -f apps/identity/Dockerfile .).

FROM node:26-alpine AS manifests
WORKDIR /repo
COPY package.json package-lock.json ./
COPY apps/identity/package.json apps/identity/
COPY apps/gateway/package.json apps/gateway/
COPY apps/purchases/package.json apps/purchases/
COPY apps/fake-sefaz/package.json apps/fake-sefaz/
COPY apps/wallet/package.json apps/wallet/
COPY apps/rewards/package.json apps/rewards/
COPY libs/auth/package.json libs/auth/
COPY libs/config/package.json libs/config/
COPY libs/contracts/package.json libs/contracts/
COPY libs/http/package.json libs/http/
COPY libs/kernel/package.json libs/kernel/
COPY libs/logger/package.json libs/logger/
COPY libs/messaging/package.json libs/messaging/
COPY libs/observability/package.json libs/observability/
COPY libs/testing/package.json libs/testing/

FROM manifests AS build
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY tsconfig.base.json ./
COPY libs libs
COPY apps/identity apps/identity
RUN npx prisma generate --config apps/identity/prisma.config.ts \
  && npx tsc -b apps/identity/tsconfig.build.json

# npm installs the production dependencies of every workspace it finds, whatever --workspace says,
# so the manifests of the other workspaces go first (libs/testing would bring testcontainers).
# Peers stay out because @prisma/client lists the Prisma CLI and TypeScript as peers; every peer
# needed at runtime is a direct dependency. Versions still come from package-lock.json.
FROM manifests AS production-dependencies
RUN rm libs/testing/package.json apps/gateway/package.json apps/purchases/package.json \
  apps/fake-sefaz/package.json apps/wallet/package.json apps/rewards/package.json \
  && npm pkg delete devDependencies \
  && npm install --omit=dev --legacy-peer-deps --ignore-scripts --no-audit --no-fund

# One-off job that applies the migrations and exits (NFR-G30): the Prisma CLI, at the version of
# package-lock.json, and the migrations, nothing else. Its install scripts fetch the schema engine.
FROM node:26-alpine AS migrate
WORKDIR /app
COPY --from=manifests /repo/package-lock.json /tmp/package-lock.json
RUN version="$(node -p "require('/tmp/package-lock.json').packages['node_modules/prisma'].version")"   && echo '{"private":true}' > package.json   && npm install --no-save --no-package-lock --no-audit --no-fund "prisma@${version}"   && rm /tmp/package-lock.json
COPY apps/identity/prisma.config.ts apps/identity/
COPY apps/identity/prisma apps/identity/prisma
USER node
CMD ["node", "node_modules/prisma/build/index.js", "migrate", "deploy", "--config", "apps/identity/prisma.config.ts"]

FROM node:26-alpine
ENV NODE_ENV=production IDENTITY_PORT=3001
WORKDIR /app
COPY --from=production-dependencies /repo/node_modules node_modules
COPY --from=manifests /repo/package.json ./
COPY --from=manifests /repo/libs libs
COPY --from=manifests /repo/apps/identity/package.json apps/identity/
COPY --from=build /repo/libs/kernel/dist libs/kernel/dist
COPY --from=build /repo/libs/config/dist libs/config/dist
COPY --from=build /repo/libs/logger/dist libs/logger/dist
COPY --from=build /repo/libs/http/dist libs/http/dist
COPY --from=build /repo/libs/auth/dist libs/auth/dist
COPY --from=build /repo/libs/contracts/dist libs/contracts/dist
COPY --from=build /repo/libs/messaging/dist libs/messaging/dist
COPY --from=build /repo/libs/observability/dist libs/observability/dist
COPY --from=build /repo/apps/identity/dist apps/identity/dist
USER node
EXPOSE 3001
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.IDENTITY_PORT + '/health/ready').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "apps/identity/dist/main.js"]
