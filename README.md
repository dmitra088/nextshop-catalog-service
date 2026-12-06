# nextshop-catalog-service

[![CI](https://github.com/dmitra088/nextshop-catalog-service/actions/workflows/ci.yml/badge.svg)](https://github.com/dmitra088/nextshop-catalog-service/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

> Part of **[NextShop](https://github.com/dmitra088/nextshop-infra)**: Next.js 16 multi-zone microfrontends with Express 5 + PostgreSQL
> services. [Live demo](https://140-245-254-0.sslip.io) · [Architecture](https://github.com/dmitra088/nextshop-infra/blob/main/docs/architecture.md) ·
> [All eleven repos](https://github.com/dmitra088/nextshop-infra#repos)

NextShop's product catalog API, built on Express 5 and PostgreSQL 17 with Drizzle.

The NextShop backend is three microservices. Each one is its own git repo with its own database. They share no
tables and talk to each other only over HTTP:

| Service | Repo | Database | Reached through the gateway at |
|---|---|---|---|
| auth-service | [nextshop-auth-service][auth-repo] | `auth_db` | `/api/auth` |
| **catalog-service** | this repo | `catalog_db` | `/api/catalog` |
| order-service | [nextshop-order-service][order-repo] | `order_db` | `/api/orders` |

catalog-service owns `catalog_db`: the departments and categories, the products with their colours and stock, and
the stock reservation tables. Browsers and the mobile app reach it through the gateway (Caddy) at `/api/catalog`. The
storefront's catalog pages call it from server code through web-kit 0.2.0's `api/catalog`, directly on the internal
network (`CATALOG_INTERNAL_URL`); the cart, wishlist, orders and admin still use web-kit's mock catalog. order-service
will call it the same way once its API is built. The only service it calls is auth-service, to check admin sessions.
Dev port **4001**, container port 4000.

The HTTP contract is nextshop-infra's [`docs/backend/api.md`][api]. Its [catalog-service section][api-catalog] has
every route with its request and response schemas and error codes, and its Conventions the rules both services
follow. [`database.md`][db] has the tables, the `product_search` view, the migrations and the seed.

## What it serves

| Route | Guard | What it answers |
|---|---|---|
| `GET /api/catalog/departments` | public | The taxonomy tree, with active-product counts at every level |
| `GET /api/catalog/products` | public | The product list: filters, search, sort and pages, plus `facets.types` |
| `GET /api/catalog/products/batch?ids=` | public | Up to 100 products by id; unknown ones and drafts in `missing` |
| `GET /api/catalog/products/:id` | public | One product, active or archived |
| `GET /api/catalog/search/refine?q=` | public | How many active products match `q` in each department |
| `GET /api/catalog/admin/products` | admin | Every product in any status (`pageSize` up to 200, optional `status`) |
| `POST /api/catalog/admin/products` | admin | A new product (201) |
| `GET /api/catalog/admin/products/:id` | admin | One product in any status, drafts included |
| `PATCH /api/catalog/admin/products/:id` | admin | Changes only the fields sent, never `stock` |
| `POST /api/catalog/admin/products/:id/stock` | admin | `{delta, note?}`: the only manual way to change stock |
| `GET /api/catalog/admin/stats` | admin | Products per status, departments, out-of-stock and low-stock products |
| `GET /healthz`, `GET /api/catalog/healthz` | none | The process is up |
| `GET /readyz` | none, app root only | Whether `catalog_db` answers `SELECT 1` within 2 s |

- **Public reads** need no session. Lists and counts include only `active` products. `/products/:id` and the batch
  also return `archived` products, flagged by `status`. A draft answers 404 `not_found`, like an unknown id; a
  malformed id (`/products/abc`, or one that isn't valid percent-encoding, such as `/products/%zz`) gets the same 404
  before any query runs. Their 200s carry `Cache-Control: public, max-age=30, stale-while-revalidate=60`.
- **The product list** takes `q`, `path`, `type` (repeated), `min` and `max` in cents, `rating`, `deals`, `sort`
  (`relevance`, `price-asc`, `price-desc`, `rating`, `newest` or `reviews`), `page` and `pageSize` (12 by default, at
  most 48). Every word of `q` must appear in the product's name, brand, department or category (`headphones` also
  matches "headphone"); a word or a `type` with a NUL character in it matches nothing, since Postgres text can't
  hold one. A page past the end answers the last page. `facets.types` counts the matches per subcategory, before the
  `type` filter. `test/parity.test.ts` checks the answers against what web-kit 0.1.0's mock catalog computes for the
  same queries.
- **Admin routes** sit behind `requireAdmin({ authInternalUrl })`, the admin router's first line. It asks
  auth-service's `get-session` about the cookie before any id, query or body is checked: 401 `unauthorized` without a
  session, 403 `forbidden` for a customer, and 503 `auth_unavailable` when auth-service can't answer.
- **Products.** A new product starts with stock, rating and review count at 0, as a draft unless the body says
  otherwise, and takes the next id (73 after the seed). PATCH changes only the fields sent; `colours`, when sent,
  replaces the whole list. The service checks what zod can't, each a 400 `validation_failed` with an issue on the
  field: `path` must name an existing leaf category, `compareAtCents` must be above the price (merged with the stored
  values on PATCH), colour names must be unique, ignoring case, and no name, brand or colour name may contain a NUL
  character, which Postgres text can't hold.
- **Stock** changes only by a delta, in one conditional `UPDATE … WHERE stock + delta >= 0`, so it can't overwrite
  units that orders reserve in the meantime, and it never goes below zero: that's a 409 `out_of_stock` with the
  current `stock`. It retries once after a deadlock or serialization failure, then answers 503 `db_busy`. Each change
  is logged at info as `stock adjusted`, with the admin's id, the product, the delta, the new stock and the note;
  there's no adjustments table.
- **Requests and errors.** Query strings and bodies are strict: an unknown key is a 400 `validation_failed`, even on
  a route that takes no query parameters. Writes must be JSON (`requireJson`, otherwise 415) of at most 100 kB
  (otherwise 413), from the gateway origin (`requireSameOrigin`, otherwise 403 `bad_origin`); there's no CORS. Errors
  use service-kit's envelope, `{"error":{"code":"…","message":"…"}}`, and Postgres's own text never reaches the body.
  A transient database error (a deadlock, a serialization failure, a lock or statement timeout) is 503 `db_busy` with
  `Retry-After: 5`.
- **Caching.** Everything except the public reads' 200s is `Cache-Control: private, no-store`, errors from the public
  reads included. The health and readiness paths are `no-store`.
- **Logs** are JSON lines: one per request, with its method, path, status, duration and `X-Request-Id` (which the
  response echoes), and never its body, query string, headers or tokens.
- **`openapi.json`** (OpenAPI 3.1) documents every route under `/api/catalog`, built from the same zod schemas the
  routes validate with. It's committed, and `GET /api/catalog/openapi.json` serves it while `API_DOCS_ENABLED` is on
  (the default outside production). The workspace's dev gateway shows it in Swagger UI at
  http://localhost:3000/api/docs, where "Try it out" calls this service through the gateway.

## Not built yet

The internal stock reservation API that order-service's checkout will call: `PUT /internal/stock/reservations/:orderId`
to reserve an order's stock and `POST /internal/stock/reservations/:orderId/release` to give it back, at the app root
behind `internalAuth()` (`X-Internal-Token`), as api.md's [Internal reservation API][internal-api] specifies. Its
tables are already in the schema, but until it's built `/internal/*` answers 404, so a real checkout can't reserve
stock here.

## Startup, health and readiness

- **Migrations.** Before it listens, the service applies `migrations/` to `catalog_db`, each migration once:
  `0000_init` (the schema) and `0001_seed-catalog` (12 departments, 59 categories and products 1–72 with their colours
  and stock, generated from web-kit 0.1.0's mock catalog). service-kit's `migrateOrExit` holds the advisory lock
  `nextshop:catalog-service:migrations` while it runs, so only one instance migrates at a time. If Postgres isn't
  reachable within 30 s, a migration fails or the journal is out of order, the service exits 1 and the container
  restarts, rather than serve an unmigrated schema.
- **Health.** `GET /healthz` (for Docker) and `GET /api/catalog/healthz` (through the gateway, where the deploy
  workflow checks the SHA) answer `{"ok":true,"service":"catalog-service","sha":"<GIT_SHA>"}` while the process is
  up. They don't touch the database.
- **Readiness.** `GET /readyz` runs `SELECT 1` on `catalog_db` with a 2 s timeout and checks nothing else, so another
  service's outage can't make Docker restart this one: 200 `{"ok":true,…}`, or 503 `{"ok":false,…}` with
  `Retry-After: 5`. It's mounted only at the app root, which the gateway doesn't route.
- **Shutdown.** On SIGTERM it stops accepting connections, lets in-flight requests finish and closes the pool.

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

## Configuration

The env is validated with zod at startup (`src/config/env.ts`): a bad value prints one line per bad variable and
exits 1. Outside production every variable has a local default, so `npm run dev` works without a `.env`; copy
[`.env.example`](.env.example) to `.env` to override them. With `NODE_ENV=production`, which the image sets,
`DATABASE_URL`, `AUTH_INTERNAL_URL`, `PUBLIC_URL` and `INTERNAL_API_TOKEN` are required.

| Variable | Local default | Production |
|---|---|---|
| `PORT` | `4001` | `4000` (set in the image) |
| `DATABASE_URL` | `postgres://catalog_user:catalog_dev_password@127.0.0.1:55432/catalog_db` | required |
| `AUTH_INTERNAL_URL` | `http://localhost:4000` | required (`http://auth-service:4000`) |
| `PUBLIC_URL` | `http://localhost:3000` | required: the site's public origin |
| `INTERNAL_API_TOKEN` | a built-in development token, shared with order-service | required, at least 32 characters |
| `API_DOCS_ENABLED` | on | off unless set to `true` |
| `LOG_LEVEL` | `info` | `info` |
| `NODE_ENV` | `development` | `production` (set in the image) |
| `GIT_SHA` | `dev` | baked in from the build arg |

- `DATABASE_URL` connects as `catalog_user`, the owner of `catalog_db`. The workspace's dev Postgres created both.
- `AUTH_INTERNAL_URL` is auth-service on the internal network: `requireAdmin` asks its `get-session` about every
  admin request.
- `PUBLIC_URL` is the gateway origin. A write whose `Origin` (or `Referer`) has another origin gets 403 `bad_origin`.
- `INTERNAL_API_TOKEN` is what order-service will send as `X-Internal-Token` once the internal API exists. A value
  you set must be at least 32 characters in every environment, and the same in order-service's `.env`. Left unset or
  empty outside production, catalog-service uses the built-in `nextshop-dev-internal-token-not-a-secret`, and
  order-service will use the same one. Production reads it from the SSM SecureString
  `/nextshop/prod/internal-api-token` and refuses to start without it.
- `API_DOCS_ENABLED` (`true` or `false`) decides whether `GET /api/catalog/openapi.json` is served. Unset or empty,
  it's on outside production and off in production.
- `GIT_SHA` is the commit the health and readiness paths report.

The service migrates `catalog_db` before it listens, so it needs Postgres even in development. `npm run dev` at the
workspace root starts it (`predev` runs `gateway:up`); to run this service alone, run `npm run gateway:up` first.

## Layout

```
src/
  index.ts                 env → logger → pg pool → migrations → app → listen → graceful shutdown
  app.ts                   api.md's middleware order: health, readiness, no-store, guards, openapi.json, routers, 404,
                           errors
  config/env.ts            zod env (local defaults outside production)
  db/client.ts             Drizzle over the pg Pool (connects lazily); Executor, the pool or a transaction
  db/migrate.ts            migrateCatalog(): the migrate() call startup and the tests share, under the lock
  db/retry.ts              retryOnce: one more attempt after a deadlock (40P01) or serialization failure (40001)
  db/schema.ts             catalog_db per database.md: taxonomy, products, colours, stock reservations, product_search
  db/statuses.ts           status lists shared by the CHECKs, zod and the code (text + CHECK, never pgEnum)
  db/text.ts               containsNul: Postgres text can't hold U+0000, so no such value reaches a query
  http/routes.ts           route definitions (method, path, guard, zod schemas, responses) and buildRouter
  http/responses.ts        shared response schemas: the error envelope, validation_failed, db_busy and the rest
  http/cache.ts            Cache-Control values, the app-wide private, no-store and sendPublicRead
  http/openapi.ts          GET /api/catalog/openapi.json: the committed file, when API_DOCS_ENABLED is on
  modules/health/
    health.routes.ts         documents /api/catalog/healthz (service-kit's healthRouter serves it)
  modules/products/        GET /products (list), /products/batch, /products/:id
    products.routes.ts       the route table and its router: URL → checks → controller
    products.controller.ts   HTTP in and out
    products.service.ts      business rules: count, clamp, page, colours, facets; batch flags; drafts hidden
    products.repository.ts   Drizzle queries over product_search: the base set, type filter, sorts, colours
    products.schema.ts       zod request schemas (api.md's) and the Product response shapes
  modules/taxonomy/        GET /departments: the tree, with leaf counts added up in the service
  modules/search/          GET /search/refine, and search.terms.ts: the strpos term rule /products uses too
  modules/admin/           /admin: products in any status, create and patch, the stock delta, stats
    admin.routes.ts          the route table, and the router whose first line is requireAdmin
    admin.service.ts         the rules zod can't check (leaf path, compare-at price, colour names, NULs), the retry
    admin.repository.ts      the queries, on the pool or inside one transaction (create, patch)
migrations/                drizzle-kit output: 0000_init (the schema), 0001_seed-catalog (products 1–72), meta/
openapi.json               generated by test/openapi.test.ts from the route tables; committed, served by http/openapi.ts
scripts/generate-seed.mjs  wrote the seed and the parity fixture from the published web-kit 0.1.0 (not in the image)
test/support/              test databases (global-setup.ts, postgres.ts, db.ts), the app on a fresh clone
                           (catalog.ts), the auth-service stub, log capture, the OpenAPI generator
test/fixtures/             catalog-parity.json: web-kit 0.1.0's own answers, for test/parity.test.ts
```

Each layer talks only to the next one down: routes → controller → service → repository. Each module exports its
route table, and both its router and `test/openapi.test.ts` are built from it, so `openapi.json` can't miss a route.
Shared plumbing (env, logging, errors, validation, guards, pool, health, readiness, migrations, shutdown) comes from
`@dmitra088/nextshop-service-kit`.

## Develop

From the workspace root:

```sh
npm run gateway:up                               # Docker: Caddy on :3000, Postgres on 127.0.0.1:55432
npm run dev -w services/catalog-service          # tsx watch on :4001 (migrates catalog_db first)
npm run lint -w services/catalog-service
npm run typecheck -w services/catalog-service
npm run test -w services/catalog-service         # needs Postgres; see Tests
npm run build -w services/catalog-service
npm run db:check -w services/catalog-service     # drizzle-kit check (no database needed)
npm run db:migrate -w services/catalog-service   # apply the migrations to your local catalog_db without starting
```

After a schema change, `npm run db:generate -w services/catalog-service -- --name=<change>` writes the SQL migration
(add `--custom` for a hand-written one, such as a data change); commit it with `migrations/meta/`. Never edit a
migration once it's merged to `main`: write a new one. Nothing regenerates the seed either; seeded data changes
through new migrations or the admin API.

With the service running:

```sh
curl -s http://localhost:4001/readyz                              # the service and catalog_db
curl -s "http://localhost:3000/api/catalog/products?pageSize=2"   # through the gateway
```

## Tests

The tests run against a real Postgres 17, never a mock, and each run makes its own throwaway databases:

- **Postgres.** Start the workspace's dev container with `npm run gateway:up` (workspace root). The setup connects to
  it as a superuser, `postgres://postgres:postgres@127.0.0.1:55432/postgres`, unless `TEST_DATABASE_ADMIN_URL` names
  another Postgres 17 superuser URL; CI sets it to its service container,
  `postgres://postgres:postgres@localhost:5432/postgres`. Without Postgres the run fails with a message saying to run
  `npm run gateway:up`. It never skips.
- **A template per run.** `test/support/global-setup.ts` (vitest's `globalSetup`) creates the role `catalog_test`
  (LOGIN, not a superuser) if it's missing, then the database `catalog_test_<run id>_tpl`, which it migrates and
  seeds through the same `migrateCatalog()` call as startup.
- **A clone per test file.** `freshDatabase()` (`test/support/db.ts`) creates `catalog_test_<run id>_<n>` from the
  template, so every file starts from the seeded catalog and the files can run in parallel. The app under test
  connects as `catalog_test`, the owner, as the service connects as `catalog_user` in production, so a missing
  privilege fails here too. Tests that need other statuses or stock levels change their own clone with SQL.
- **Cleanup.** When the run ends, teardown drops that run's `catalog_test_<run id>_*` databases. Nothing reads or
  writes your `auth_db`, `catalog_db` or `order_db`, and no assertion depends on what's in them. A run that dies
  before its teardown leaves its databases behind. They're harmless; while no test run is going, list them and drop
  each one by its exact name (workspace root):

  ```sh
  docker compose -f dev/compose.yml exec postgres psql -U postgres \
    -c "SELECT datname FROM pg_database WHERE starts_with(datname, 'catalog_test_')"
  docker compose -f dev/compose.yml exec postgres psql -U postgres \
    -c 'DROP DATABASE "catalog_test_<run id>_tpl" WITH (FORCE)'
  ```

- **Connections.** vitest runs at most 4 files at once, and each clone's pool has at most 3 connections, so the shared
  dev Postgres doesn't run out.
- **Stubs and fixtures.** `test/support/auth-stub.ts` stands in for auth-service's `get-session`: the cookies
  `better-auth.session_token=user-a` and `user-b` are customers, `admin` is an admin, and any other cookie has no
  session. `test/parity.test.ts` sends every case in `test/fixtures/catalog-parity.json` (60 listings, the home page's
  popular list, the departments tree and 12 refine queries) and expects exactly what web-kit 0.1.0 computed for it.
  `scripts/generate-seed.mjs` wrote the fixture along with the seed; its header describes the layout.
- **Concurrency.** `test/admin-stock.test.ts` races 20 deltas of −1 on stock 10 (exactly ten succeed) and provokes a
  real deadlock to check the retry. From a superuser connection to its own clone it holds the product's row and then
  asks for a `SHARE` lock on `products`, which makes Postgres abort the delta with 40P01 after `deadlock_timeout` (1 s
  by default). That's one more reason `TEST_DATABASE_ADMIN_URL` must be a superuser.
- **OpenAPI.** `test/openapi.test.ts` fails when `openapi.json` differs from the route tables. After changing a
  route, run `UPDATE_OPENAPI=1 npm test` in this folder (Git Bash) and commit the file.

## Docker and CI

- **`Dockerfile`:** multi-stage `node:24-alpine`. `npm ci` takes the GitHub Packages token as a BuildKit secret, then
  `tsc` and `npm prune --omit=dev --omit=optional`. The runtime stage copies `migrations/` to `/app/migrations`, runs
  as the non-root `node` user with `ENV PORT=4000` and a Node `fetch` healthcheck on `/healthz`, and starts with
  `CMD ["node","dist/index.js"]`. Build it with:

  ```sh
  docker build --secret id=npm_token,env=NODE_AUTH_TOKEN --build-arg GIT_SHA=$(git rev-parse HEAD) \
    -t catalog-service:local .
  ```

  A change to the Dockerfile or `migrations/` also gets the Docker smoke in nextshop-infra's [execution-plan.md][b2]
  (B2's acceptance): run with production's 128 MB memory cap against an empty database, the image migrates and seeds
  it, `GET /readyz` answers 200 and `GET /api/catalog/products?pageSize=1` reports `"total":72`.
- **`ci.yml`** runs on pull requests (or by hand): `npm ci`, lint, typecheck, the "Migrations match the schema" step
  (`drizzle-kit check`, and `drizzle-kit generate` must find nothing to write), the tests against a Postgres 17
  service container (`TEST_DATABASE_ADMIN_URL` points at it, and the `openapi.json` check is one of the tests) and
  the build. A pull request that only changes Markdown or `docs/` doesn't start it.
- **`deploy.yml`** runs on pushes to `main` (or by hand) and calls nextshop-infra's shared `deploy-app.yml` with
  `app: catalog-service` and `health-path: /api/catalog/healthz`, but only when the repo variable `DEPLOY_ENABLED` is
  `true`. It stays unset until the services' rollout ([B7][b7] in nextshop-infra's execution plan).

[auth-repo]: https://github.com/dmitra088/nextshop-auth-service
[order-repo]: https://github.com/dmitra088/nextshop-order-service
[api]: https://github.com/dmitra088/nextshop-infra/blob/main/docs/backend/api.md
[api-catalog]: https://github.com/dmitra088/nextshop-infra/blob/main/docs/backend/api.md#catalog-service
[internal-api]: https://github.com/dmitra088/nextshop-infra/blob/main/docs/backend/api.md#internal-reservation-api
[db]: https://github.com/dmitra088/nextshop-infra/blob/main/docs/backend/database.md#catalog_db
[b2]: https://github.com/dmitra088/nextshop-infra/blob/main/docs/backend/execution-plan.md#b2-catalog-service
[b7]: https://github.com/dmitra088/nextshop-infra/blob/main/docs/backend/execution-plan.md#b7-aws-rollout

## License

[MIT](LICENSE) © 2026 Debjoy Mitra
