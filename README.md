# nextshop-catalog-service

**Skeleton — Phase 2.** NextShop's product catalog API: Express 5 + PostgreSQL (Drizzle). For now the zones use
web-kit's mock catalog. This repo holds the structure, tooling, health routes and draft tables, ready for the real
endpoints.

- Owns `/api/catalog/*` behind the gateway (contracts §2). Dev port **4001**, container port 4000.
- `GET /healthz` and `GET /api/catalog/healthz` → `{"ok":true,"service":"catalog-service","sha":"<GIT_SHA>"}` with
  `Cache-Control: no-store`.
- Example route: `GET /api/catalog/products` validates its query, then answers
  `501 {"error":{"code":"not_implemented","message":"Arrives in Phase 2; the zones use web-kit mock data until then."}}`.
- Writes must be JSON (`requireJson`, otherwise 415) from the gateway origin (`requireSameOrigin`, otherwise 403).
  There's no CORS.

## Install

`@dmitra088/nextshop-service-kit` comes from GitHub Packages, which needs a token even for your own private packages.
`.npmrc` reads it from `NODE_AUTH_TOKEN`, and the GitHub CLI's token works (it has `read:packages`):

```powershell
# PowerShell (the variable lasts for this terminal only)
$env:NODE_AUTH_TOKEN = gh auth token
npm ci
```

```sh
# Git Bash, macOS, Linux
NODE_AUTH_TOKEN=$(gh auth token) npm ci
```

Without it npm stops with `E401 Unauthorized … nextshop-service-kit`. If a failed install leaves a half-written
`node_modules` that Windows won't let npm remove (`EPERM`), close editors using the folder, delete `node_modules` and
run the install again.

On its own this repo runs only catalog-service, at http://localhost:4001. To run the whole site, clone
[nextshop-infra](https://github.com/dmitra088/nextshop-infra), the workspace root: `npm run clone` there fetches every
repo into place, then `npm install` (with the same token) and `npm run dev` serve it at http://localhost:3000.

## Layout

```
src/
  index.ts                 env → logger → pg pool → app → listen → graceful shutdown
  app.ts                   health, JSON + same-origin guards, routers, 404 and error handlers
  config/env.ts            zod env (local defaults outside production)
  db/client.ts             Drizzle over the pg Pool (connects lazily)
  db/schema.ts             draft tables: products
  modules/products/
    products.routes.ts       URL → middleware → controller
    products.controller.ts   HTTP in/out
    products.service.ts      business rules (501 for now)
    products.repository.ts   Drizzle queries (draft list query)
    products.schema.ts       zod request schemas (mirror web-kit's catalog-query)
migrations/                drizzle-kit output (empty until Phase 2)
```

Each layer only talks to the next one down. Shared plumbing (env, logging, errors, validation, guards, pool, health,
shutdown) comes from `@dmitra088/nextshop-service-kit`.

## Configuration

| Var | Local default | Production |
|---|---|---|
| `PORT` | `4001` | `4000` (set in the image) |
| `DATABASE_URL` | `postgres://catalog_user:catalog_dev_password@127.0.0.1:55432/catalog_db` | required |
| `AUTH_INTERNAL_URL` | `http://localhost:4000` | required (`http://auth-service:4000`) |
| `PUBLIC_URL` | `http://localhost:3000` | required (`https://dXXXX.cloudfront.net`) |
| `LOG_LEVEL` | `info` | |
| `GIT_SHA` | `dev` | baked in from the build arg |

Because of these defaults, `npm run dev` at the workspace root works without a `.env` or a running database. See
[`.env.example`](.env.example).

## Develop

```sh
npm run dev -w services/catalog-service        # tsx watch on :4001
npm run lint -w services/catalog-service
npm run typecheck -w services/catalog-service
npm run test -w services/catalog-service       # starts the app on port 0: health paths, 501, validation, guards
npm run build -w services/catalog-service
npm run db:generate -w services/catalog-service  # SQL migrations from src/db/schema.ts → migrations/
```

## Phase 2 checklist

- Generate and apply the first migration, and seed it from web-kit's mock catalog (ids `"1"`…`"72"`, prices in cents).
- Implement `ProductsService.list` on top of `ProductsRepository.list`, plus a total count.
- Add product detail, departments, search, and admin writes behind `requireAdmin({ authInternalUrl })`.
- Set the repo variable `DEPLOY_ENABLED=true` and add the service to the prod compose file.

## Docker and CI

- `Dockerfile`: multi-stage `node:24-alpine`. `npm ci` takes the GitHub Packages token as a BuildKit secret, then
  `tsc` and `npm prune --omit=dev --omit=optional`. The runtime runs as non-root with `ENV PORT=4000`, a Node `fetch` healthcheck on
  `/healthz`, and `CMD ["node","dist/index.js"]`.
- `ci.yml`: lint, typecheck, test, build on pull requests.
- `deploy.yml`: calls the shared `deploy-app.yml` with `app: catalog-service` and
  `health-path: /api/catalog/healthz`, but only when the repo variable `DEPLOY_ENABLED` is `true`. It stays unset
  until Phase 2.
