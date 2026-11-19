import { randomBytes } from "node:crypto";
import { createLogger, createPool, migrate } from "@dmitra088/nextshop-service-kit";
import type { TestProject } from "vitest/node";
import { createDb } from "../../src/db/client.js";
import { migrateCatalog } from "../../src/db/migrate.js";
import {
  dropDatabasesWithPrefix,
  ensureTestRole,
  MIGRATIONS_FOLDER,
  TEST_DATABASE_PREFIX,
  TEST_ROLE,
  testDatabaseUrl,
  withAdmin,
} from "./postgres.js";

declare module "vitest" {
  export interface ProvidedContext {
    /** This run's databases: `template` is migrated and seeded once; db.ts clones it as `<prefix><n>`. */
    catalogTestDatabases: { prefix: string; template: string };
  }
}

/**
 * Migrates `name` as TEST_ROLE, through the same migrateCatalog() call src/index.ts makes, so the tables belong to the
 * role the app connects as and the seed runs exactly as in production. Then it closes the pool: Postgres refuses to
 * copy a template that anyone is connected to.
 */
async function migrateTemplate(name: string): Promise<void> {
  const pool = createPool(testDatabaseUrl(name), { max: 2, applicationName: "catalog-service-test-setup" });
  try {
    const logger = createLogger("catalog-service", { level: "warn" });
    await migrateCatalog(migrate, { db: createDb(pool), pool, logger, migrationsFolder: MIGRATIONS_FOLDER });
  } finally {
    await pool.end();
  }
}

/** vitest globalSetup: one migrated template per run, dropped with every clone when the run ends. */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const prefix = `${TEST_DATABASE_PREFIX}${randomBytes(4).toString("hex")}_`;
  const template = `${prefix}tpl`;

  await withAdmin(async (admin) => {
    try {
      await ensureTestRole(admin);
      await admin.query(
        `CREATE DATABASE ${admin.escapeIdentifier(template)} OWNER ${admin.escapeIdentifier(TEST_ROLE)}`
      );
      await migrateTemplate(template);
    } catch (error) {
      // vitest runs no teardown when setup fails, so clean up here.
      await dropDatabasesWithPrefix(admin, prefix).catch(() => undefined);
      throw error;
    }
  });

  project.provide("catalogTestDatabases", { prefix, template });
  return () => withAdmin((admin) => dropDatabasesWithPrefix(admin, prefix));
}
