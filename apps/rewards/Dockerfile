# Build context: the repository root (docker build -f apps/rewards/Dockerfile .).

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
COPY apps/rewards apps/rewards
RUN npx tsc -b apps/rewards/tsconfig.build.json

# See apps/identity/Dockerfile: only this service's workspaces, production dependencies, no peers.
FROM manifests AS production-dependencies
RUN rm libs/testing/package.json apps/identity/package.json apps/gateway/package.json \
  apps/purchases/package.json apps/fake-sefaz/package.json apps/wallet/package.json \
  && npm pkg delete devDependencies \
  && npm install --omit=dev --legacy-peer-deps --ignore-scripts --no-audit --no-fund

# The same image runs the migration job (NFR-G30): node apps/rewards/dist/migrate.js.
FROM node:26-alpine
ENV NODE_ENV=production REWARDS_PORT=3004
WORKDIR /app
COPY --from=production-dependencies /repo/node_modules node_modules
COPY --from=manifests /repo/package.json ./
COPY --from=manifests /repo/libs libs
COPY --from=manifests /repo/apps/rewards/package.json apps/rewards/
COPY --from=build /repo/libs/kernel/dist libs/kernel/dist
COPY --from=build /repo/libs/config/dist libs/config/dist
COPY --from=build /repo/libs/logger/dist libs/logger/dist
COPY --from=build /repo/libs/http/dist libs/http/dist
COPY --from=build /repo/libs/auth/dist libs/auth/dist
COPY --from=build /repo/libs/contracts/dist libs/contracts/dist
COPY --from=build /repo/libs/messaging/dist libs/messaging/dist
COPY --from=build /repo/libs/observability/dist libs/observability/dist
COPY --from=build /repo/apps/rewards/dist apps/rewards/dist
USER node
EXPOSE 3004
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.REWARDS_PORT + '/health/ready').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "apps/rewards/dist/main.js"]
