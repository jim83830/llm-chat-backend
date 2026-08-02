# Build context is the repository root, because pnpm needs the workspace
# manifest and lockfile to resolve this package's dependencies.
#
#   docker build -f apps/server/Dockerfile .

FROM node:22-alpine AS base
# The root `prepare` script installs husky's git hooks, which is meaningless in
# an image. HUSKY=0 makes husky itself no-op where it is installed.
ENV HUSKY=0
RUN npm install --global pnpm@9.0.6
WORKDIR /repo

# --- dependencies ----------------------------------------------------------
# Only the manifests, so this layer is reused whenever source changes but
# dependencies do not.
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/
RUN pnpm install --frozen-lockfile

# Production dependencies, resolved separately so the runtime image never sees
# TypeScript, tsup, vitest, or Testcontainers.
FROM base AS prod-deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/
# --ignore-scripts as well as HUSKY=0: with devDependencies skipped, husky is
# not installed at all, so `prepare` fails as "husky: not found" before husky
# can read the variable. None of the runtime dependencies have install scripts.
RUN pnpm install --frozen-lockfile --prod --ignore-scripts

# --- build -----------------------------------------------------------------
FROM deps AS build
COPY tsconfig.json ./
COPY apps/server ./apps/server
RUN pnpm --filter server build

# --- runtime ---------------------------------------------------------------
FROM base AS runtime
ENV NODE_ENV=production

# pnpm links each package's node_modules into a store at the workspace root, so
# both directories have to keep their original paths for resolution to work.
COPY --from=prod-deps /repo/node_modules ./node_modules
COPY --from=prod-deps /repo/apps/server/node_modules ./apps/server/node_modules
COPY --from=build /repo/apps/server/dist ./apps/server/dist
COPY apps/server/package.json ./apps/server/
# The migrator resolves this relative to the working directory.
COPY apps/server/drizzle ./apps/server/drizzle

WORKDIR /repo/apps/server
USER node
EXPOSE 3000

CMD ["node", "dist/index.js"]
