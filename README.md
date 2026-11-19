# nextshop-catalog-service

**Skeleton — Phase 2.** NextShop's product catalog API: Express 5 + PostgreSQL (Drizzle). For now the zones use
web-kit's mock catalog. This repo holds `catalog_db`'s schema with its migrations and seed, the public catalog reads,
and the admin product, stock and stats routes; the internal reservation API comes next.

- Owns `/api/catalog/*` behind the gateway (contracts §2). Dev port **4001**, container port 4000.
- At startup it applies `migrations/` (the schema, then on an empty database the catalog seed) under the advisory lock
  `nextshop:catalog-service:migrations`, and only then listens. If Postgres isn't reachable within 30 s, or the
  journal is out of order, it exits 1.
- `GET /healthz` and `GET /api/catalog/healthz` → `{"ok":true,"service":"catalog-service","sha":"<GIT_SHA>"}` with
  `Cache-Control: no-store`.
- `GET /readyz` (app root only; the gateway doesn't route it) runs `SELECT 1` on `catalog_db` with a 2 s timeout: 200
  `{"ok":true,…}`, or 503 `{"ok":false,…}` with `Retry-After: 5`. `Cache-Control: no-store`.
- Public reads, no session needed: `GET /api/catalog/departments` (the taxonomy with active-product counts),
  `/products` (filter, search, sort and page; `facets.types`), `/products/batch?ids=`, `/products/:id` (active and
  archived products) and `/search/refine?q=` (matches per department). Lists and counts include only active
  products, and drafts answer like unknown ids. Their 200s are `Cache-Control: public, max-age=30,
  stale-while-revalidate=60`.
- Admin routes under `/api/catalog/admin`, behind `requireAdmin({ authInternalUrl })`, which asks auth-service about
  the session cookie before anything else runs (401 without a session, 403 for a customer, 503 `auth_unavailable`):
  `GET` and `POST /products` (the list takes `pageSize` up to 200 and `status`; a new product gets id 73 or higher),
  `GET` and `PATCH /products/:id` (any status, drafts included; PATCH changes only the fields sent, replaces the
  colours as a set and never takes `stock`), `POST /products/:id/stock {delta, note?}` and `GET /stats`. The service
  checks what zod can't: `path` must name an existing leaf category, `compareAtCents` must be above the price (merged
  with the stored values on PATCH), and colour names must be unique ignoring case, each a 400 on its field.
- Stock changes only by a delta: one conditional `UPDATE … WHERE stock + delta >= 0`, so it never overwrites units a
  reservation took and never goes below zero (409 `out_of_stock` with the current `stock`). It retries once on a
  deadlock or serialization failure before answering 503 `db_busy`. Each adjustment is logged at info with the admin's
  id, the delta, the new stock and the note; there's no adjustments table.
- Every other response, errors from the public reads included, is `Cache-Control: private, no-store`.
- Writes must be JSON (`requireJson`, otherwise 415) from the gateway origin (`requireSameOrigin`, otherwise 403).
  There's no CORS.
- `openapi.json` (OpenAPI 3.1) documents every route under `/api/catalog`. It is generated from the routes' zod
  schemas and isn't served. The contract is nextshop-infra's
  [`docs/backend/api.md`](https://github.com/dmitra088/nextshop-infra/blob/main/docs/backend/api.md).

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
  index.ts                 env → logger → pg pool → migrations → app → listen → graceful shutdown
  app.ts                   api.md's middleware order: health, readiness, no-store, guards, routers, 404, errors
  config/env.ts            zod env (local defaults outside production)
  db/client.ts             Drizzle over the pg Pool (connects lazily); Executor, the pool or a transaction
  db/migrate.ts            the migrate() call startup and the tests share: Drizzle's migrator under the lock
  db/retry.ts              retryOnce: one more attempt after a deadlock (40P01) or serialization failure (40001)
  db/schema.ts             catalog_db per database.md: taxonomy, products, colours, stock reservations, product_search
  db/statuses.ts           status lists shared by the CHECKs, zod and the code (text + CHECK, never pgEnum)
  http/routes.ts           route definitions (method, path, guard, zod schemas, responses) and buildRouter
  http/responses.ts        shared response schemas (the error envelope, validation_failed, db_busy)
  http/cache.ts            Cache-Control values, the app-wide private, no-store and sendPublicRead
  modules/health/
    health.routes.ts         documents /api/catalog/healthz (service-kit's healthRouter serves it)
  modules/products/        GET /products (list), /products/batch, /products/:id
    products.routes.ts       the route table and its router: URL → checks → controller
    products.controller.ts   HTTP in/out
    products.service.ts      business rules: count, clamp, page, colours, facets; batch flags; drafts hidden
    products.repository.ts   Drizzle queries over product_search: the base set, type filter, sorts, colours
    products.schema.ts       zod request schemas (api.md's) and the Product response shapes
  modules/taxonomy/        GET /departments: the tree, with leaf counts added up in the service
  modules/search/          GET /search/refine, and search.terms.ts: the strpos term rule /products uses too
  modules/admin/           /admin: products in any status, create and patch, the stock delta, stats
    admin.routes.ts          the route table, and the router whose first line is requireAdmin
    admin.service.ts         the rules zod can't check (leaf path, compare-at price, colour names), the retry
    admin.repository.ts      the queries, on the pool or inside one transaction (create, patch)
migrations/                drizzle-kit output: 0000_init (the schema), 0001_seed-catalog (products 1–72), meta/
openapi.json               generated by test/openapi.test.ts from the route tables; committed, not served
scripts/generate-seed.mjs  wrote 0001_seed-catalog.sql from the published web-kit 0.1.0 (not in the image)
test/support/              test databases (global-setup.ts, db.ts), the app on a fresh clone (catalog.ts), the
                           auth-service stub, log capture, the OpenAPI generator
test/fixtures/             catalog-parity.json: web-kit 0.1.0's own answers, for test/parity.test.ts
```

Each layer only talks to the next one down. Each module exports its route table, and both its router and
`test/openapi.test.ts` are built from it, so `openapi.json` can't miss a route. Shared plumbing (env, logging, errors,
validation, guards, pool, health, readiness, migrations, shutdown) comes from `@dmitra088/nextshop-service-kit`.

## Configuration

| Var | Local default | Production |
|---|---|---|
| `PORT` | `4001` | `4000` (set in the image) |
| `DATABASE_URL` | `postgres://catalog_user:catalog_dev_password@127.0.0.1:55432/catalog_db` | required |
| `AUTH_INTERNAL_URL` | `http://localhost:4000` | required (`http://auth-service:4000`) |
| `PUBLIC_URL` | `http://localhost:3000` | required (`https://dXXXX.cloudfront.net`) |
| `INTERNAL_API_TOKEN` | a built-in dev token, the same as order-service's | required, 32+ characters (SSM) |
| `LOG_LEVEL` | `info` | |
| `GIT_SHA` | `dev` | baked in from the build arg |

Because of these defaults, `npm run dev` at the workspace root works without a `.env`. It does need Postgres, which
`npm run dev` starts (`gateway:up`), because the service migrates `catalog_db` before it listens. A token you set must
be at least 32 characters and the same in order-service's `.env`. See [`.env.example`](.env.example).

## Develop

```sh
npm run dev -w services/catalog-service        # tsx watch on :4001
npm run lint -w services/catalog-service
npm run typecheck -w services/catalog-service
npm run test -w services/catalog-service       # needs Postgres: npm run gateway:up first
npm run build -w services/catalog-service
npm run db:generate -w services/catalog-service  # SQL migrations from src/db/schema.ts → migrations/
npm run db:check -w services/catalog-service     # drizzle-kit check (no database needed)
npm run db:migrate -w services/catalog-service   # apply them to the local catalog_db (root `npm run db:migrate`: both)
```

### Tests

The tests run against a real Postgres 17: the dev container (`npm run gateway:up`), or the superuser URL in
`TEST_DATABASE_ADMIN_URL` (CI sets it to its service container). Without Postgres they fail and say so; they never
skip.

- `test/support/global-setup.ts` creates the role `catalog_test` (LOGIN, not a superuser) if it's missing, then one
  template database per run, `catalog_test_<run id>_tpl`, migrated and seeded through the same `migrate()` call as
  startup.
- `freshDatabase()` (`test/support/db.ts`) gives a test file its own copy of the template. The app under test connects
  as `catalog_test`, the owner, as the service connects as `catalog_user` in production.
- When the run ends, every `catalog_test_<run id>_*` database is dropped. Nothing touches `auth_db`, `catalog_db` or
  `order_db`. A crashed run can leave some behind; they're harmless, and dropping them by hand clears them.
- `test/openapi.test.ts` fails when `openapi.json` differs from the route tables. To rewrite the file, run
  `UPDATE_OPENAPI=1 npm test` (Git Bash) in this folder, then commit it.
- `test/parity.test.ts` sends every case in `test/fixtures/catalog-parity.json` (listings, the home page's popular
  list, departments, refine) and expects exactly what web-kit 0.1.0 computed for it. `scripts/generate-seed.mjs`
  wrote the fixture; its header describes the layout. Tests that need other statuses or stock change their own
  clone with SQL.
- The admin tests sign in through `test/support/auth-stub.ts`, an in-process stand-in for auth-service's
  `get-session` (users A and B are customers, `admin` is an admin). `test/admin-stock.test.ts` races 20 deltas on one
  product, and provokes a real deadlock to check the retry: it holds the product's row and then a `SHARE` lock on
  `products` from a superuser connection to its own clone (so `TEST_DATABASE_ADMIN_URL` must be a superuser, as the
  setup needs anyway), which makes Postgres abort the delta with 40P01 after `deadlock_timeout` (1 s by default).

## Phase 2 checklist

- Add the internal reservation API behind `internalAuth()`.
- Set the repo variable `DEPLOY_ENABLED=true` and add the service to the prod compose file.

## Docker and CI

- `Dockerfile`: multi-stage `node:24-alpine`. `npm ci` takes the GitHub Packages token as a BuildKit secret, then
  `tsc` and `npm prune --omit=dev --omit=optional`. The runtime copies `migrations/` next to `dist/`, runs as non-root
  with `ENV PORT=4000`, a Node `fetch` healthcheck on `/healthz`, and `CMD ["node","dist/index.js"]`.
- `ci.yml`: lint, typecheck, a check that `migrations/` matches the schema, test (against a Postgres 17 service
  container, including the `openapi.json` check) and build, on pull requests (or run by hand).
- `deploy.yml`: calls the shared `deploy-app.yml` with `app: catalog-service` and
  `health-path: /api/catalog/healthz`, but only when the repo variable `DEPLOY_ENABLED` is `true`. It stays unset
  until Phase 2.
