import {
  errorHandler,
  healthRouter,
  httpLogger,
  notFoundHandler,
  readinessRouter,
  requireJson,
  requireSameOrigin,
  type Logger,
} from "@dmitra088/nextshop-service-kit";
import express from "express";
import type { Pool } from "pg";
import type { Env } from "./config/env.js";
import type { Database } from "./db/client.js";
import { noStore } from "./http/cache.js";
import { openApiRouter } from "./http/openapi.js";
import { adminRouter, adminRoutes } from "./modules/admin/admin.routes.js";
import { GATEWAY_HEALTH_PATH } from "./modules/health/health.routes.js";
import { productsRouter, productsRoutes } from "./modules/products/products.routes.js";
import { searchRouter, searchRoutes } from "./modules/search/search.routes.js";
import { taxonomyRouter, taxonomyRoutes } from "./modules/taxonomy/taxonomy.routes.js";

const SERVICE = "catalog-service";

export type AppDeps = {
  env: Pick<Env, "GIT_SHA" | "PUBLIC_URL" | "AUTH_INTERNAL_URL" | "API_DOCS_ENABLED">;
  logger: Logger;
  /** The service's own pool: GET /readyz asks it, and nothing else. */
  pool: Pool;
  db: Database;
};

/**
 * The app, in api.md's middleware order (Conventions, "Paths"). Anything with state, such as a rate limiter, is created
 * in here rather than at module level, so every test gets a fresh one.
 */
export function createApp({ env, logger, pool, db }: AppDeps): express.Express {
  const app = express();
  app.disable("x-powered-by");
  // Caddy and the zones reach the service from private compose addresses, so req.ip becomes the viewer address they
  // put in X-Forwarded-For rather than a container's.
  app.set("trust proxy", "uniquelocal");

  app.use(httpLogger(logger));
  // /healthz for Docker; /api/catalog/healthz is the path the gateway routes here (contracts §2).
  app.use(healthRouter({ service: SERVICE, sha: env.GIT_SHA, path: ["/healthz", GATEWAY_HEALTH_PATH] }));
  // GET /readyz, SELECT 1 on catalog_db, for the compose healthcheck: at the root, where the gateway doesn't route.
  app.use(readinessRouter({ service: SERVICE, sha: env.GIT_SHA, pool }));
  app.use(noStore);
  // JSON only, and writes only from the gateway origin. There is no CORS: browsers reach this service same-origin.
  app.use(requireJson, requireSameOrigin(env.PUBLIC_URL), express.json({ limit: "100kb" }));

  // GET /api/catalog/openapi.json for the dev gateway's Swagger UI; off in production unless API_DOCS_ENABLED=true.
  if (env.API_DOCS_ENABLED) app.use(openApiRouter());

  // api.md's mount order: /internal (internalAuth), then /api/catalog/admin (requireAdmin), then the public reads,
  // which need no guard. Their 200s are the only responses sent with Cache-Control: public (http/cache.ts).
  // The admin router asks auth-service about every request under its prefix before anything else runs.
  app.use(adminRoutes.prefix, adminRouter({ db, authInternalUrl: env.AUTH_INTERNAL_URL }));
  app.use(taxonomyRoutes.prefix, taxonomyRouter(db));
  app.use(productsRoutes.prefix, productsRouter(db));
  app.use(searchRoutes.prefix, searchRouter(db));

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
