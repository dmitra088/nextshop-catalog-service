import { createLogger, createPool, loadEnv, onShutdown } from "@dmitra088/nextshop-service-kit";
import { createApp } from "./app.js";
import { envSchema } from "./config/env.js";
import { createDb } from "./db/client.js";

const env = loadEnv(envSchema);
const logger = createLogger("catalog-service", { level: env.LOG_LEVEL });

process.on("unhandledRejection", (reason) => {
  logger.fatal({ err: reason }, "unhandled promise rejection");
  process.exit(1);
});
process.on("uncaughtException", (error) => {
  logger.fatal({ err: error }, "uncaught exception");
  process.exit(1);
});

// The pool connects lazily, so the skeleton starts even when Postgres isn't running.
const pool = createPool(env.DATABASE_URL, { logger, applicationName: "catalog-service" });
const app = createApp({ env, logger, db: createDb(pool) });

const server = app.listen(env.PORT, (error) => {
  if (error) {
    logger.fatal({ err: error }, `could not listen on port ${env.PORT}`);
    process.exit(1);
  }
  logger.info({ port: env.PORT, sha: env.GIT_SHA }, "catalog-service listening");
});

// Outlive the gateway's idle upstream connections (Caddy keeps them 2 minutes) to avoid sporadic 502s.
server.keepAliveTimeout = 130_000;
server.headersTimeout = 131_000;

onShutdown(server, () => pool.end(), { logger });
