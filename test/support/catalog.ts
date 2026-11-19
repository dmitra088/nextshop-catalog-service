import { createLogger } from "@dmitra088/nextshop-service-kit";
import { createApp } from "../../src/app.js";
import { envSchema } from "../../src/config/env.js";
import { freshDatabase, type TestDatabase } from "./db.js";
import { serve } from "./http.js";

// The service as the public reads' tests use it: the real app over real HTTP, on a fresh copy of the seeded catalog.

export type CatalogResponse<T> = {
  status: number;
  /** The Cache-Control header, which tells a public read's 200 from everything else. */
  cacheControl: string | null;
  body: T;
};

export type Catalog = {
  /** This file's own clone: change product rows through `database.pool`, never in the dev databases. */
  database: TestDatabase;
  base: string;
  /** GETs `path` (with its query string) and parses the JSON answer. */
  get: <T = unknown>(path: string) => Promise<CatalogResponse<T>>;
  close: () => Promise<void>;
};

const env = envSchema.parse({ NODE_ENV: "test", GIT_SHA: "abc1234" });
const logger = createLogger("catalog-service", { level: "silent" });

/** Starts the app on a fresh database. `close()` stops it and drops the database. */
export async function startCatalog(): Promise<Catalog> {
  const database = await freshDatabase();
  try {
    const served = await serve(createApp({ env, logger, pool: database.pool, db: database.db }));
    return {
      database,
      base: served.base,
      get: async <T>(path: string) => {
        const response = await fetch(`${served.base}${path}`);
        return {
          status: response.status,
          cacheControl: response.headers.get("cache-control"),
          body: (await response.json()) as T,
        };
      },
      close: async () => {
        await served.close();
        await database.drop();
      },
    };
  } catch (error) {
    await database.drop();
    throw error;
  }
}

/** service-kit's error envelope, as the tests read it. */
export type ErrorEnvelope = {
  error: { code: string; message: string; issues?: { location: string; path: string; code: string }[] };
};
