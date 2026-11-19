import { createPool } from "@dmitra088/nextshop-service-kit";
import type { Pool } from "pg";
import { inject } from "vitest";
import { createDb, type Database } from "../../src/db/client.js";
import { hasSqlState, TEST_ROLE, testDatabaseUrl, withAdmin } from "./postgres.js";

export type TestDatabase = {
  name: string;
  /** Connects as catalog_test, the database's owner. */
  url: string;
  /** At most 3 connections, so the files running in parallel leave the shared dev Postgres room. */
  pool: Pool;
  db: Database;
  /** Ends the pool and drops the database. */
  drop: () => Promise<void>;
};

// Files run in parallel, each with its own copy of this module, so a counter alone could hand two files the same
// number: a name another file already took is skipped instead.
let next = 1;

/** This run's database names, which only exist once vitest has run test/support/global-setup.ts. */
function runDatabases(): { prefix: string; template: string } {
  const provided = inject("catalogTestDatabases") as { prefix: string; template: string } | undefined;
  if (!provided) throw new Error("the test databases aren't set up: run the tests with npm test (vitest.config.ts)");
  return provided;
}

async function createTestDatabase(fromTemplate: boolean): Promise<TestDatabase> {
  const { prefix, template } = runDatabases();
  const name = await withAdmin(async (admin) => {
    for (let attempt = 0; attempt < 1000; attempt += 1) {
      const candidate = `${prefix}${next}`;
      next += 1;
      const copy = fromTemplate ? ` TEMPLATE ${admin.escapeIdentifier(template)}` : "";
      try {
        await admin.query(
          `CREATE DATABASE ${admin.escapeIdentifier(candidate)}${copy} OWNER ${admin.escapeIdentifier(TEST_ROLE)}`
        );
        return candidate;
      } catch (error) {
        // 42P04: the name exists; 23505: another file's CREATE DATABASE of the same name committed first.
        if (!hasSqlState(error, "42P04", "23505")) throw error;
      }
    }
    throw new Error(`no free database name under ${prefix} after 1000 attempts`);
  });

  const url = testDatabaseUrl(name);
  const pool = createPool(url, { max: 3, applicationName: "catalog-service-test" });
  return {
    name,
    url,
    pool,
    db: createDb(pool),
    drop: async () => {
      await pool.end();
      await withAdmin((admin) => admin.query(`DROP DATABASE IF EXISTS ${admin.escapeIdentifier(name)} WITH (FORCE)`));
    },
  };
}

/** A copy of this run's template: migrated and seeded, the catalog exactly as a fresh production database has it. */
export function freshDatabase(): Promise<TestDatabase> {
  return createTestDatabase(true);
}

/** An empty database owned by catalog_test, for a test that migrates it itself. */
export function emptyDatabase(): Promise<TestDatabase> {
  return createTestDatabase(false);
}
