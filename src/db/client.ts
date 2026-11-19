import { drizzle, type NodePgQueryResultHKT } from "drizzle-orm/node-postgres";
import type { PgDatabase } from "drizzle-orm/pg-core";
import type { Pool } from "pg";
import * as schema from "./schema.js";

/** Drizzle over the service's pg Pool. Nothing connects until the first query. */
export const createDb = (pool: Pool) => drizzle({ client: pool, schema });

export type Database = ReturnType<typeof createDb>;

/**
 * What a query runs on: the pool's Drizzle instance, or the transaction db.transaction() hands its callback. Both
 * extend this class, so a repository built on it works the same inside a transaction and outside one.
 */
export type Executor = PgDatabase<NodePgQueryResultHKT, typeof schema>;
