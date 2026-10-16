import { drizzle } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";
import * as schema from "./schema.js";

/** Drizzle over the service's pg Pool. Nothing connects until the first query. */
export const createDb = (pool: Pool) => drizzle({ client: pool, schema });

export type Database = ReturnType<typeof createDb>;
