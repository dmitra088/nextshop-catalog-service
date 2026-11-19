import { createServer, type AddressInfo } from "node:net";
import { createLogger, createPool } from "@dmitra088/nextshop-service-kit";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { envSchema } from "../src/config/env.js";
import { createDb } from "../src/db/client.js";
import { freshDatabase, type TestDatabase } from "./support/db.js";
import { serve, type Served } from "./support/http.js";

const env = envSchema.parse({ NODE_ENV: "test", GIT_SHA: "abc1234" });
const logger = createLogger("catalog-service", { level: "silent" });

const appOn = (pool: Pool) => createApp({ env, logger, pool, db: createDb(pool) });

/** A port on 127.0.0.1 that nothing listens on: taken from the OS, then given back. */
async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

describe("GET /readyz", () => {
  let database: TestDatabase;
  let served: Served;

  beforeAll(async () => {
    database = await freshDatabase();
    served = await serve(appOn(database.pool));
  });

  afterAll(async () => {
    await served?.close();
    await database?.drop();
  });

  it("answers 200 with the service and SHA when catalog_db answers", async () => {
    const response = await fetch(`${served.base}/readyz`);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ ok: true, service: "catalog-service", sha: "abc1234" });
  });

  it("answers 503 within 2.5 s when the database can't be reached", async () => {
    const pool = createPool(`postgres://catalog_test:unused@127.0.0.1:${await closedPort()}/catalog_db`);
    const unreachable = await serve(appOn(pool));
    try {
      const started = performance.now();
      const response = await fetch(`${unreachable.base}/readyz`);
      const elapsed = performance.now() - started;

      expect(response.status).toBe(503);
      expect(elapsed).toBeLessThan(2_500);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("retry-after")).toBe("5");
      expect(await response.json()).toEqual({ ok: false, service: "catalog-service", sha: "abc1234" });
    } finally {
      await unreachable.close();
      await pool.end();
    }
  });

  it("is served only at the app root, where the gateway doesn't route", async () => {
    const response = await fetch(`${served.base}/api/catalog/readyz`);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: { code: "not_found", message: "Not found." } });
  });
});
