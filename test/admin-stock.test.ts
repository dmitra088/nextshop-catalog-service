import { createPool } from "@dmitra088/nextshop-service-kit";
import { Client, type Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { createDb } from "../src/db/client.js";
import { PRIVATE_NO_STORE } from "../src/http/cache.js";
import { adminRoutes } from "../src/modules/admin/admin.routes.js";
import type { StockResult } from "../src/modules/admin/admin.schema.js";
import { ADMIN, adminProduct, ageProduct } from "./support/admin.js";
import { startAuthStub, STUB_USERS, type AuthStub } from "./support/auth-stub.js";
import { send, startCatalog, testEnv, type Catalog, type ErrorEnvelope } from "./support/catalog.js";
import { serve, type Served } from "./support/http.js";
import { captureLogs } from "./support/logs.js";
import { adminDatabaseUrl } from "./support/postgres.js";

const NOT_FOUND = { error: { code: "not_found", message: "Not found." } };
const DB_BUSY = { error: { code: "db_busy", message: "The database is busy. Please try again in a moment." } };

const outOfStock = (stock: number) => ({
  error: { code: "out_of_stock", message: "Stock can't go below zero.", stock },
});

/** How Drizzle starts the delta's conditional UPDATE: what the failure injection below aims at. */
const STOCK_UPDATE = 'update "products" set "stock"';

const RETRY_MESSAGE = "stock adjustment aborted by Postgres; retrying once";

let stub: AuthStub;
let catalog: Catalog;
const { logger, lines } = captureLogs();

beforeAll(async () => {
  stub = await startAuthStub();
  catalog = await startCatalog({ authInternalUrl: stub.url, logger });
});

afterAll(async () => {
  await catalog?.close();
  await stub?.close();
});

/** POST /admin/products/:id/stock as the admin, to this file's app or to another one at `base`. */
const adjust = (id: string | number, body: unknown, base = catalog.base) =>
  send<StockResult>(base, "POST", `${ADMIN}/products/${id}/stock`, { as: "admin", body });

const query = (text: string, values?: unknown[]) => catalog.database.pool.query(text, values);

async function stockOf(id: number): Promise<number> {
  const { rows } = await catalog.database.pool.query<{ stock: number }>("SELECT stock FROM products WHERE id = $1", [
    id,
  ]);
  const [row] = rows;
  if (!row) throw new Error(`no product ${id}`);
  return row.stock;
}

const setStock = (id: number, stock: number) => query("UPDATE products SET stock = $2 WHERE id = $1", [id, stock]);

const retryLines = () => lines.filter((line) => line.msg === RETRY_MESSAGE);

describe("POST /api/catalog/admin/products/:id/stock", () => {
  it("leaves stock 0 after 20 concurrent deltas of -1 on stock 10: ten 200s, ten 409 out_of_stock", async () => {
    await setStock(30, 10);

    const answers = await Promise.all(Array.from({ length: 20 }, () => adjust(30, { delta: -1 })));

    const succeeded = answers.filter((answer) => answer.status === 200);
    const refused = answers.filter((answer) => answer.status === 409);
    expect(succeeded).toHaveLength(10);
    expect(refused).toHaveLength(10);
    // Every decrement that went through saw its own result, 9 down to 0; every refusal found the shelf empty.
    expect(succeeded.map((answer) => answer.body.stock).sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    for (const answer of [...succeeded, ...refused]) expect(answer.cacheControl).toBe(PRIVATE_NO_STORE);
    for (const answer of refused) expect(answer.body).toEqual(outOfStock(0));
    expect(await stockOf(30)).toBe(0);
  });

  it("answers api.md's example: 409 out_of_stock with the current stock, which stays as it was", async () => {
    await setStock(6, 3);
    const refused = await adjust(6, { delta: -5, note: "Damaged in the warehouse" });
    expect(refused.status).toBe(409);
    expect(refused.body).toEqual(outOfStock(3));
    expect(adminRoutes.routes.stock.responses[409].schema.parse(refused.body)).toEqual(refused.body);
    expect(await stockOf(6)).toBe(3);

    const emptied = await adjust(6, { delta: -3 });
    expect(emptied.status).toBe(200);
    expect(emptied.body).toEqual({ id: "6", stock: 0 });
    expect(adminRoutes.routes.stock.responses[200].schema.parse(emptied.body)).toEqual(emptied.body);
  });

  it("adds and removes up to 10,000 units at a time, whatever the product's status", async () => {
    await setStock(9, 0);
    expect((await adjust(9, { delta: 10_000 })).body).toEqual({ id: "9", stock: 10_000 });
    expect((await adjust(9, { delta: -10_000 })).body).toEqual({ id: "9", stock: 0 });

    // Admins restock drafts and archived products too, ready for when they go back on sale.
    await query("UPDATE products SET status = 'draft' WHERE id = 10");
    await query("UPDATE products SET status = 'archived' WHERE id = 11");
    expect((await adjust(10, { delta: 1 })).body).toEqual({ id: "10", stock: 101 });
    expect((await adjust(11, { delta: -100 })).body).toEqual({ id: "11", stock: 0 });
  });

  it("changes the stock and updatedAt, and nothing else", async () => {
    await ageProduct(catalog, 8);
    const before = await adminProduct(catalog, "8");
    expect((await adjust(8, { delta: 7 })).body).toEqual({ id: "8", stock: before.stock + 7 });
    const { stock, updatedAt, ...rest } = await adminProduct(catalog, "8");
    const { stock: _stock, updatedAt: previous, ...unchanged } = before;
    expect(stock).toBe(before.stock + 7);
    expect(rest).toEqual(unchanged);
    expect(Date.parse(updatedAt)).toBeGreaterThan(Date.parse(previous));
  });

  it("answers an unknown or malformed id with 404 not_found", async () => {
    for (const id of ["73", "999999999", "abc", "0", "1.5", "%zz", "%FF"]) {
      const { status, cacheControl, body } = await adjust(id, { delta: 1 });
      expect(status, id).toBe(404);
      expect(cacheControl).toBe(PRIVATE_NO_STORE);
      expect(body, id).toEqual(NOT_FOUND);
    }
    expect((await adjust(73, { delta: -1 })).body).toEqual(NOT_FOUND);
  });

  it("refuses a delta of 0, beyond 10,000 either way or not an integer, a long note and unknown keys", async () => {
    await setStock(12, 50);
    const cases: [body: unknown, path: string][] = [
      [{ delta: 0 }, "delta"],
      [{ delta: 10_001 }, "delta"],
      [{ delta: -10_001 }, "delta"],
      [{ delta: 1.5 }, "delta"],
      [{ delta: "5" }, "delta"],
      [{}, "delta"],
      [{ delta: 1, note: "x".repeat(201) }, "note"],
      [{ delta: 1, note: 5 }, "note"],
      [{ delta: 1, stock: 51 }, ""],
      [undefined, ""],
    ];
    for (const [body, path] of cases) {
      const answer = await adjust(12, body);
      expect(answer.status, JSON.stringify(body)).toBe(400);
      expect(answer.cacheControl).toBe(PRIVATE_NO_STORE);
      const { error } = answer.body as unknown as ErrorEnvelope;
      expect(error.code).toBe("validation_failed");
      expect(
        error.issues?.map((issue) => [issue.location, issue.path]),
        JSON.stringify(body)
      ).toEqual([["body", path]]);
    }
    expect((await adjust(12, { delta: 0 })).body).toMatchObject({
      error: { issues: [{ path: "delta", message: "Must not be 0." }] },
    });
    expect(await stockOf(12)).toBe(50);
    // A note of 200 characters is fine.
    expect((await adjust(12, { delta: 1, note: "x".repeat(200) })).body).toEqual({ id: "12", stock: 51 });
  });

  it("logs each adjustment with the admin, the product, the delta, the new stock and the note", async () => {
    await setStock(7, 100);
    const answer = await adjust(7, { delta: 5, note: "  Returned item, back on sale  " });
    expect(answer.body).toEqual({ id: "7", stock: 105 });
    const logged = lines.find((line) => line.msg === "stock adjusted" && line.reqId === answer.requestId);
    expect(logged).toMatchObject({
      level: "info",
      adminId: STUB_USERS.admin.id,
      productId: "7",
      delta: 5,
      stock: 105,
      note: "Returned item, back on sale",
    });

    const withoutNote = await adjust(7, { delta: -1 });
    const plain = lines.find((line) => line.msg === "stock adjusted" && line.reqId === withoutNote.requestId);
    expect(plain).toMatchObject({ adminId: STUB_USERS.admin.id, productId: "7", delta: -1, stock: 104 });
    expect(plain).not.toHaveProperty("note");

    // A refused change changed nothing, so it isn't logged as an adjustment.
    const refused = await adjust(7, { delta: -105 });
    expect(refused.status).toBe(409);
    expect(lines.some((line) => line.msg === "stock adjusted" && line.reqId === refused.requestId)).toBe(false);
  });
});

/** Statements of this clone that wait for a lock and are the delta's UPDATE. */
async function waitingStockUpdates(): Promise<number> {
  const { rows } = await catalog.database.pool.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM pg_stat_activity " +
      "WHERE datname = current_database() AND wait_event_type = 'Lock' AND starts_with(query, $1)",
    [STOCK_UPDATE]
  );
  return rows[0]?.n ?? 0;
}

/** Polls `condition` until it holds, and fails after `timeoutMs`. */
async function until(condition: () => Promise<boolean>, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`still waiting after ${timeoutMs} ms`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

type Injected = { served: Served; attempts: () => number; close: () => Promise<void> };

/**
 * The app on this file's clone, through a pool whose stock UPDATEs fail with the SQLSTATEs in `failures`, one per
 * attempt, before they reach Postgres, the way a deadlock or a serialization failure ends a statement. Once the list
 * runs out, the UPDATEs run for real. `attempts` counts every stock UPDATE the app tried.
 */
async function injectFailures(failures: string[]): Promise<Injected> {
  const pool: Pool = createPool(catalog.database.url, { max: 2, applicationName: "catalog-service-test" });
  const run = pool.query.bind(pool) as (config: unknown, values?: unknown) => Promise<unknown>;
  let attempts = 0;
  const failing = (config: unknown, values?: unknown): Promise<unknown> => {
    const text = typeof config === "string" ? config : (config as { text?: unknown } | null)?.text;
    if (typeof text === "string" && text.startsWith(STOCK_UPDATE)) {
      attempts += 1;
      const code = failures.shift();
      // Shaped like pg's DatabaseError: an Error whose code is the SQLSTATE.
      if (code !== undefined) return Promise.reject(Object.assign(new Error(`injected SQLSTATE ${code}`), { code }));
    }
    return run(config, values);
  };
  pool.query = failing as unknown as Pool["query"];
  const env = testEnv({ authInternalUrl: stub.url });
  const served = await serve(createApp({ env, logger, pool, db: createDb(pool) }));
  return {
    served,
    attempts: () => attempts,
    close: async () => {
      await served.close();
      await pool.end();
    },
  };
}

describe("the stock delta when Postgres aborts it", () => {
  it("retries once after a real deadlock, and the stock changes exactly once", async () => {
    await setStock(40, 50);
    const retriesBefore = retryLines().length;
    // A superuser connection: only a superuser may raise its own deadlock_timeout, which makes the delta the victim.
    const locker = new Client({ connectionString: adminDatabaseUrl(catalog.database.name) });
    await locker.connect();
    try {
      await locker.query("SET deadlock_timeout = '1min'");
      await locker.query("BEGIN");
      await locker.query("SELECT stock FROM products WHERE id = 40 FOR UPDATE");
      const answer = adjust(40, { delta: -1 });
      // Not left unhandled if an assertion below fails first.
      answer.catch(() => undefined);

      // The delta holds ROW EXCLUSIVE on products and waits for the row the locker holds.
      await until(async () => (await waitingStockUpdates()) === 1);
      // SHARE conflicts with that ROW EXCLUSIVE, so each now waits for the other. When the delta has waited for
      // deadlock_timeout (1 s by default), Postgres finds the cycle and aborts the delta with 40P01, which grants this.
      await locker.query("LOCK TABLE products IN SHARE MODE");
      // The service's second attempt waits for the locker; ending its transaction lets it through.
      await locker.query("ROLLBACK");

      const { status, body } = await answer;
      expect(status).toBe(200);
      expect(body).toEqual({ id: "40", stock: 49 });
    } finally {
      await locker.end();
    }
    expect(await stockOf(40)).toBe(49);
    const retries = retryLines().slice(retriesBefore);
    expect(retries).toHaveLength(1);
    expect(retries[0]).toMatchObject({ level: "warn", productId: "40", err: { code: "40P01" } });
  }, 30_000);

  it("retries a serialization failure once", async () => {
    await setStock(41, 20);
    const injected = await injectFailures(["40001"]);
    try {
      const { status, body } = await adjust(41, { delta: 2 }, injected.served.base);
      expect(status).toBe(200);
      expect(body).toEqual({ id: "41", stock: 22 });
      expect(injected.attempts()).toBe(2);
    } finally {
      await injected.close();
    }
    expect(retryLines().at(-1)).toMatchObject({ level: "warn", productId: "41", err: { code: "40001" } });
    expect(await stockOf(41)).toBe(22);
  });

  it("answers 503 db_busy with Retry-After: 5 when the retry fails too, and changes nothing", async () => {
    await setStock(42, 20);
    const retriesBefore = retryLines().length;
    const injected = await injectFailures(["40P01", "40P01"]);
    try {
      const { status, retryAfter, cacheControl, body } = await adjust(42, { delta: -1 }, injected.served.base);
      expect(status).toBe(503);
      expect(retryAfter).toBe("5");
      expect(cacheControl).toBe(PRIVATE_NO_STORE);
      expect(body).toEqual(DB_BUSY);
      expect(injected.attempts()).toBe(2);
    } finally {
      await injected.close();
    }
    expect(retryLines().slice(retriesBefore)).toHaveLength(1);
    expect(await stockOf(42)).toBe(20);
  });

  it("doesn't retry a statement timeout: one attempt, then 503 db_busy", async () => {
    await setStock(43, 20);
    const retriesBefore = retryLines().length;
    const injected = await injectFailures(["57014"]);
    try {
      const { status, body } = await adjust(43, { delta: -1 }, injected.served.base);
      expect(status).toBe(503);
      expect(body).toEqual(DB_BUSY);
      expect(injected.attempts()).toBe(1);
    } finally {
      await injected.close();
    }
    expect(retryLines().slice(retriesBefore)).toHaveLength(0);
    expect(await stockOf(43)).toBe(20);
  });
});
