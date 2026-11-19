import type { Logger, MigrateOptions } from "@dmitra088/nextshop-service-kit";
import { migrate as runDrizzleMigrations } from "drizzle-orm/node-postgres/migrator";
import type { Pool } from "pg";
import type { Database } from "./client.js";

/** One catalog-service instance at a time migrates catalog_db: the others wait for this advisory lock. */
export const MIGRATION_LOCK_NAME = "nextshop:catalog-service:migrations";

/** service-kit's `migrate` (throws) or `migrateOrExit` (logs fatal and exits 1). */
type Migrate = (fn: () => Promise<void>, options: MigrateOptions) => Promise<void>;

export type MigrateCatalogDeps = {
  db: Database;
  /** The pool `db` runs on: migrate() holds the lock on one of its connections while Drizzle migrates on another. */
  pool: Pool;
  logger: Logger;
  /** The drizzle-kit output folder: the schema (0000_init), the catalog seed (0001_seed-catalog) and meta/. */
  migrationsFolder: string;
};

/**
 * The migrate(fn, options) call of database.md's "Running migrations at startup": Drizzle's migrator over the
 * service's own Drizzle instance, run by service-kit under the lock and the out-of-order guard. src/index.ts calls it
 * with migrateOrExit before it listens, and the tests' template database (test/support/global-setup.ts) with migrate,
 * so the tests' schema and seed come about exactly as production's do.
 */
export function migrateCatalog(run: Migrate, deps: MigrateCatalogDeps): Promise<void> {
  const { db, pool, logger, migrationsFolder } = deps;
  return run(() => runDrizzleMigrations(db, { migrationsFolder }), {
    pool,
    logger,
    migrationsFolder,
    lockName: MIGRATION_LOCK_NAME,
  });
}
