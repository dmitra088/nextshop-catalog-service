# syntax=docker/dockerfile:1

# Build: docker build --secret id=npm_token,env=NODE_AUTH_TOKEN --build-arg GIT_SHA=$(git rev-parse HEAD) .
# The npm token (read:packages, for @dmitra088/nextshop-service-kit) is a BuildKit secret, never a build arg.

FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
RUN --mount=type=secret,id=npm_token,env=NODE_AUTH_TOKEN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build
# --omit=optional too: dev packages that are also optional peers of runtime packages (@types/pg, via drizzle-orm) are
# "devOptional" and survive --omit=dev alone. No runtime package needs an optional dependency here.
RUN --mount=type=secret,id=npm_token,env=NODE_AUTH_TOKEN npm prune --omit=dev --omit=optional

FROM node:24-alpine AS runtime
ENV NODE_ENV=production \
    PORT=4000 \
    NODE_OPTIONS=--enable-source-maps
WORKDIR /app
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
# The SQL migrations and meta/_journal.json, at /app/migrations: dist/index.js applies them before it listens.
COPY migrations ./migrations
# GET /api/catalog/openapi.json serves it (dist/http/openapi.js reads /app/openapi.json), but only with
# API_DOCS_ENABLED=true: it is off in production by default.
COPY openapi.json ./openapi.json
# The image's built-in non-root user (uid 1000). The app writes nothing to disk.
USER node
EXPOSE 4000
# No curl in the image: Node's fetch does the check.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 4000) + '/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
# Last, so a new SHA doesn't invalidate the layers above. /healthz reports it and the deploy workflow asserts it.
ARG GIT_SHA=dev
ENV GIT_SHA=${GIT_SHA}
CMD ["node", "dist/index.js"]
