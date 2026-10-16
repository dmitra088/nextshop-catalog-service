import {
  errorHandler,
  healthRouter,
  httpLogger,
  notFoundHandler,
  requireJson,
  requireSameOrigin,
  type Logger,
} from "@dmitra088/nextshop-service-kit";
import express from "express";
import type { Env } from "./config/env.js";
import type { Database } from "./db/client.js";
import { productsRouter } from "./modules/products/products.routes.js";

export type AppDeps = {
  env: Pick<Env, "GIT_SHA" | "PUBLIC_URL">;
  logger: Logger;
  db: Database;
};

export function createApp({ env, logger, db }: AppDeps): express.Express {
  const app = express();
  app.disable("x-powered-by");

  app.use(httpLogger(logger));
  // /healthz for Docker; /api/catalog/healthz is the path the gateway routes here (contracts §2).
  app.use(healthRouter({ service: "catalog-service", sha: env.GIT_SHA, path: ["/healthz", "/api/catalog/healthz"] }));

  // JSON only, and writes only from the gateway origin. There is no CORS: browsers reach this service same-origin.
  app.use(requireJson);
  app.use(requireSameOrigin(env.PUBLIC_URL));
  app.use(express.json({ limit: "100kb" }));

  app.use("/api/catalog", productsRouter(db));

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
