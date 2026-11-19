import { fileURLToPath } from "node:url";
import { createLogger, createPool, loadEnv, migrateOrExit, onShutdown } from "@dmitra088/nextshop-service-kit";
import { createApp } from "./app.js";
import { envSchema } from "./config/env.js";
import { createDb } from "./db/client.js";
import { migrateCatalog } from "./db/migrate.js";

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

// dist/index.js in the image and src/index.ts under tsx both sit one level below the repo root, so this is
// /app/migrations in the image (the Dockerfile copies it there) and <repo>/migrations in development.
const migrationsFolder = fileURLToPath(new URL("../migrations", import.meta.url));
const pool = createPool(env.DATABASE_URL, { logger, applicationName: "catalog-service" });
const db = createDb(pool);

// Before listening: the schema, and on an empty database the seed. Postgres that doesn't come up within 30 s, or an
// out-of-order journal, exits 1, so the container restarts instead of serving an unmigrated schema.
await migrateCatalog(migrateOrExit, { db, pool, logger, migrationsFolder });

const app = createApp({ env, logger, pool, db });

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
