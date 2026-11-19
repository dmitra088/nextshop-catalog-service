import { createLogger, migrate } from "@dmitra088/nextshop-service-kit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrateCatalog } from "../src/db/migrate.js";
import { products } from "../src/db/schema.js";
import { emptyDatabase, type TestDatabase } from "./support/db.js";
import { MIGRATIONS_FOLDER } from "./support/postgres.js";

type LogLine = { level: string; msg: string; migrations?: string[] };

describe("catalog_db migrations", () => {
  let database: TestDatabase;
  const lines: LogLine[] = [];
  const logger = createLogger("catalog-service", {
    level: "info",
    destination: {
      write(line: string) {
        lines.push(JSON.parse(line) as LogLine);
      },
    },
  });

  const runMigrations = () =>
    migrateCatalog(migrate, { db: database.db, pool: database.pool, logger, migrationsFolder: MIGRATIONS_FOLDER });

  const rowsOf = async <T extends object>(sql: string): Promise<T[]> => (await database.pool.query<T>(sql)).rows;

  /** count(*) and friends come back from pg as strings. */
  const count = async (sql: string): Promise<number> => Number((await rowsOf<{ n: string }>(sql))[0]?.n);

  /** What a second migrate() must leave alone: the migration log, the objects, the rows and the next product id. */
  const snapshot = async () => ({
    migrations: await rowsOf("SELECT id, hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id"),
    relations: await rowsOf(
      "SELECT table_name, table_type FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1"
    ),
    rows: await rowsOf(`SELECT
      (SELECT count(*) FROM departments)::int AS departments,
      (SELECT count(*) FROM categories)::int AS categories,
      (SELECT count(*) FROM products)::int AS products,
      (SELECT count(*) FROM product_colours)::int AS colours,
      (SELECT sum(stock) FROM products)::int AS stock`),
    productIds: await rowsOf("SELECT last_value FROM products_id_seq"),
  });

  beforeAll(async () => {
    // Empty, not a copy of the template: this file migrates it itself, as startup does on a new volume.
    database = await emptyDatabase();
    await runMigrations();
  });

  afterAll(async () => {
    await database?.drop();
  });

  it("applies the schema and then the seed, in order", () => {
    expect(lines.find((line) => line.msg === "applying migrations")?.migrations).toEqual([
      "0000_init",
      "0001_seed-catalog",
    ]);
    expect(lines.some((line) => line.msg === "migrations applied")).toBe(true);
  });

  it("seeds 72 products with ids 1 to 72, 12 departments and 59 categories", async () => {
    const [seeded] = await rowsOf<{ ids: number[] }>("SELECT array_agg(id ORDER BY id) AS ids FROM products");
    expect(seeded?.ids).toEqual(Array.from({ length: 72 }, (_, index) => index + 1));
    expect(await count("SELECT count(*) AS n FROM departments")).toBe(12);
    expect(await count("SELECT count(*) AS n FROM categories")).toBe(59);
  });

  it("seeds the taxonomy, colours and stock that database.md describes", async () => {
    expect(await count("SELECT count(*) AS n FROM departments WHERE featured")).toBe(6);
    expect(await count("SELECT count(*) AS n FROM categories WHERE parent_id IS NULL")).toBe(49);
    expect(await count("SELECT count(*) AS n FROM categories WHERE parent_id IS NOT NULL")).toBe(10);
    expect(await count("SELECT count(*) AS n FROM product_colours")).toBe(61);
    expect(await count("SELECT count(DISTINCT product_id) AS n FROM product_colours")).toBe(26);
    expect(await count("SELECT count(*) AS n FROM products WHERE status <> 'active'")).toBe(0);
    // 100 units each, except the four low-stock demo items.
    expect(await rowsOf("SELECT id, stock FROM products WHERE stock <> 100 ORDER BY id")).toEqual([
      { id: 3, stock: 3 },
      { id: 13, stock: 2 },
      { id: 21, stock: 4 },
      { id: 44, stock: 5 },
    ]);
  });

  it("lists every product in product_search, with its taxonomy path and search text", async () => {
    expect(await count("SELECT count(*) AS n FROM product_search")).toBe(72);
    expect(await rowsOf("SELECT path, search_text FROM product_search WHERE id = 1")).toEqual([
      {
        path: "electronics/audio/headphones",
        search_text: "studio over-ear monitor, matte black aurelis audio electronics audio headphones",
      },
    ]);
  });

  it("gives a product inserted without an id the id 73", async () => {
    const [leaf] = await rowsOf<{ id: number }>(
      "SELECT id FROM categories WHERE slug = 'headphones' AND parent_id IS NOT NULL"
    );
    const inserted = await database.db
      .insert(products)
      .values({ name: "Test Monitor", brand: "Test", priceCents: 1000, categoryId: Number(leaf?.id) })
      .returning({ id: products.id, status: products.status, stock: products.stock });
    expect(inserted).toEqual([{ id: 73, status: "draft", stock: 0 }]);
  });

  it("changes nothing when migrate() runs again", async () => {
    const before = await snapshot();
    lines.length = 0;

    await runMigrations();

    expect(await snapshot()).toEqual(before);
    expect(lines.map((line) => line.msg)).toContain("database schema is up to date");
    expect(lines.some((line) => line.msg === "applying migrations")).toBe(false);
  });
});
