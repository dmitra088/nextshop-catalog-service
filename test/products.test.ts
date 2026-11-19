import { createLogger, createPool } from "@dmitra088/nextshop-service-kit";
import { Client, type Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type * as z from "zod";
import { createApp } from "../src/app.js";
import { envSchema } from "../src/config/env.js";
import { createDb } from "../src/db/client.js";
import { PRIVATE_NO_STORE, PUBLIC_READ } from "../src/http/cache.js";
import { productsRoutes } from "../src/modules/products/products.routes.js";
import type { Batch, Product, ProductList } from "../src/modules/products/products.schema.js";
import { startCatalog, type Catalog, type ErrorEnvelope } from "./support/catalog.js";
import { serve, type Served } from "./support/http.js";

const NOT_FOUND = { error: { code: "not_found", message: "Not found." } };

/**
 * Ids that Express's router can't percent-decode: %zz and a cut-off escape aren't percent-encoding at all, and %FF is,
 * but not of UTF-8. They are malformed ids too, never the router's 400.
 */
const UNDECODABLE_IDS = ["%zz", "%E0%A4%A", "%FF"];

/** Product 15 as api.md's detail example shows it, with its seeded stock. */
const CABLE: Product = {
  id: "15",
  name: "Braided USB-C Cable, 2 m",
  brand: "Lumen",
  priceCents: 1800,
  compareAtCents: null,
  currency: "USD",
  rating: 4.6,
  reviewCount: 5120,
  path: ["electronics", "computers", "accessories"],
  colours: [],
  imageUrl: null,
  status: "active",
  stock: 100,
};

const ids = (items: readonly { id: string }[]) => items.map((item) => item.id);

const issuePaths = (body: unknown) => (body as ErrorEnvelope).error.issues?.map((issue) => issue.path);

describe("public product reads", () => {
  let catalog: Catalog;

  beforeAll(async () => {
    catalog = await startCatalog();
    const { pool } = catalog.database;
    // Product 1 archived, as api.md's batch example has it, and product 2 a draft: two of the eight headphones, so the
    // listings below are the seeded ones without them. Product 70 gets a name with % and _ for the literal-match test.
    await pool.query("UPDATE products SET status = 'archived', updated_at = now() WHERE id = 1");
    await pool.query("UPDATE products SET status = 'draft', updated_at = now() WHERE id = 2");
    await pool.query("UPDATE products SET name = 'Dot_Grid Notebook, 100% recycled', updated_at = now() WHERE id = 70");
  });

  afterAll(async () => {
    await catalog?.close();
  });

  describe("GET /api/catalog/products/:id", () => {
    it("answers api.md's Product", async () => {
      const { status, body } = await catalog.get<Product>("/api/catalog/products/15");
      expect(status).toBe(200);
      expect(body).toEqual(CABLE);
    });

    it("sends colours in swatch order, and a two-slug path for a product on a category leaf", async () => {
      expect((await catalog.get<Product>("/api/catalog/products/6")).body.colours).toEqual([
        { name: "Slate", hex: "#5c6470" },
        { name: "Matte black", hex: "#171717" },
      ]);
      const skillet = await catalog.get<Product>("/api/catalog/products/27");
      expect(skillet.body).toMatchObject({ name: "Cast Iron Skillet, 26 cm", path: ["home", "kitchen"] });
    });

    it("answers an archived product with 200 and status archived", async () => {
      const { status, body } = await catalog.get<Product>("/api/catalog/products/1");
      expect(status).toBe(200);
      expect(body).toMatchObject({
        id: "1",
        status: "archived",
        priceCents: 24800,
        compareAtCents: 29900,
        path: ["electronics", "audio", "headphones"],
      });
      expect(body.colours.map((colour) => colour.name)).toEqual(["Matte black", "Sand", "Slate"]);
    });

    it("answers a draft and an unknown id with 404 not_found", async () => {
      for (const id of ["2", "73", "999999999"]) {
        const { status, cacheControl, body } = await catalog.get(`/api/catalog/products/${id}`);
        expect(status, id).toBe(404);
        expect(cacheControl, id).toBe(PRIVATE_NO_STORE);
        expect(body, id).toEqual(NOT_FOUND);
      }
    });

    it("answers a malformed id with 404 not_found", async () => {
      for (const id of ["abc", "0", "01", "-1", "1.5", "1e3", "1234567890", "15abc", ...UNDECODABLE_IDS]) {
        const { status, body } = await catalog.get(`/api/catalog/products/${id}`);
        expect(status, id).toBe(404);
        expect(body, id).toEqual(NOT_FOUND);
      }
    });

    it("takes no query string: any key is a 400 validation_failed, after the id's own check", async () => {
      const { status, cacheControl, body } = await catalog.get("/api/catalog/products/15?colours=0");
      expect(status).toBe(400);
      expect(cacheControl).toBe(PRIVATE_NO_STORE);
      expect(body).toEqual({
        error: {
          code: "validation_failed",
          message: "Some fields are missing or invalid.",
          issues: [{ location: "query", path: "", message: 'Unrecognized key: "colours"', code: "unrecognized_keys" }],
        },
      });
      // A malformed id is still answered 404 first.
      for (const id of ["abc", "%zz"]) {
        const malformed = await catalog.get(`/api/catalog/products/${id}?colours=0`);
        expect(malformed.status, id).toBe(404);
        expect(malformed.body, id).toEqual(NOT_FOUND);
      }
    });
  });

  describe("GET /api/catalog/products/batch", () => {
    it("isn't routed to /products/:id", async () => {
      const { status, body } = await catalog.get<Batch>("/api/catalog/products/batch?ids=1,2");
      expect(status).toBe(200);
      // Product 1 is archived and comes back flagged; product 2 is a draft, which only admins see.
      expect(ids(body.items)).toEqual(["1"]);
      expect(body.items[0]?.status).toBe("archived");
      expect(body.missing).toEqual(["2"]);
    });

    it("answers api.md's example: archived products flagged, unknown ids in missing", async () => {
      const { body } = await catalog.get<Batch>("/api/catalog/products/batch?ids=15,999,1");
      expect(body.items.map(({ id, status }) => ({ id, status }))).toEqual([
        { id: "15", status: "active" },
        { id: "1", status: "archived" },
      ]);
      expect(body.items[0]).toEqual(CABLE);
      expect(body.missing).toEqual(["999"]);
    });

    it("keeps the order of first appearance and answers a repeated id once", async () => {
      const { body } = await catalog.get<Batch>("/api/catalog/products/batch?ids=20,3,20,999,15,3,2,999");
      expect(ids(body.items)).toEqual(["20", "3", "15"]);
      expect(body.missing).toEqual(["999", "2"]);
      // Stock is per product, with the seeded low-stock value for product 3.
      expect(body.items[1]).toMatchObject({ id: "3", stock: 3 });
    });

    it("takes up to 100 ids", async () => {
      const hundred = Array.from({ length: 100 }, (_, index) => String((index % 72) + 1));
      const { status, body } = await catalog.get<Batch>(`/api/catalog/products/batch?ids=${hundred.join(",")}`);
      expect(status).toBe(200);
      // All 72 once, product 2 (the draft) in missing.
      expect(body.items).toHaveLength(71);
      expect(body.missing).toEqual(["2"]);

      const tooMany = await catalog.get(`/api/catalog/products/batch?ids=${[...hundred, "1"].join(",")}`);
      expect(tooMany.status).toBe(400);
      expect(issuePaths(tooMany.body)).toEqual(["ids"]);
    });

    it("answers malformed ids with 400 validation_failed", async () => {
      for (const query of ["", "?ids=", "?ids=abc", "?ids=0", "?ids=01", "?ids=1,,2", "?ids=1,", "?ids=1234567890"]) {
        const { status, cacheControl, body } = await catalog.get<ErrorEnvelope>(`/api/catalog/products/batch${query}`);
        expect(status, query).toBe(400);
        expect(cacheControl, query).toBe(PRIVATE_NO_STORE);
        expect(body.error.code, query).toBe("validation_failed");
        expect(issuePaths(body), query).toEqual(["ids"]);
      }
      // One list, not repeated parameters; and no other parameters.
      expect((await catalog.get("/api/catalog/products/batch?ids=1&ids=2")).status).toBe(400);
      expect((await catalog.get("/api/catalog/products/batch?ids=1&page=1")).status).toBe(400);
    });
  });

  describe("GET /api/catalog/products", () => {
    it("lists active products only", async () => {
      const all = await catalog.get<ProductList>("/api/catalog/products?pageSize=48&page=2");
      expect(all.body.total).toBe(70);
      // The second page holds products 51 to 72, so the 48 before them are 3 to 50: neither 1 nor 2.
      expect(ids(all.body.items)).toEqual(Array.from({ length: 22 }, (_, index) => String(index + 51)));

      // api.md's worked example without products 1 and 2: names containing "headphone" first, then id order.
      const { body } = await catalog.get<ProductList>("/api/catalog/products?q=headphone");
      expect(ids(body.items)).toEqual(["3", "7", "14", "4", "5", "6", "8"]);
      expect(body.total).toBe(7);
      expect(body.facets.types).toEqual({ headphones: 6, amplifiers: 1 });
    });

    it("answers api.md's example with whole products", async () => {
      const { status, body } = await catalog.get<ProductList>(
        "/api/catalog/products?path=electronics/audio&sort=price-asc&pageSize=2"
      );
      expect(status).toBe(200);
      expect(body).toEqual({
        items: [
          {
            id: "11",
            name: "Smart Speaker Mini",
            brand: "Lumen",
            priceCents: 4900,
            compareAtCents: 6900,
            currency: "USD",
            rating: 4.2,
            reviewCount: 3105,
            path: ["electronics", "audio", "speakers"],
            colours: [
              { name: "Matte black", hex: "#171717" },
              { name: "Sand", hex: "#c9c5bd" },
            ],
            imageUrl: null,
            status: "active",
            stock: 100,
          },
          {
            id: "6",
            name: "Sport Clip Earphone, sweatproof",
            brand: "Northwind",
            priceCents: 6400,
            compareAtCents: null,
            currency: "USD",
            rating: 4.1,
            reviewCount: 1760,
            path: ["electronics", "audio", "headphones"],
            colours: [
              { name: "Slate", hex: "#5c6470" },
              { name: "Matte black", hex: "#171717" },
            ],
            imageUrl: null,
            status: "active",
            stock: 100,
          },
        ],
        // api.md's 14, less the archived and the draft headphones.
        total: 12,
        page: 1,
        pageCount: 6,
        facets: { types: { headphones: 6, speakers: 3, turntables: 1, amplifiers: 2 } },
      });
    });

    it("clamps a page past the end to the last page", async () => {
      const last = await catalog.get<ProductList>("/api/catalog/products?page=99");
      expect(last.body).toMatchObject({ total: 70, page: 6, pageCount: 6 });
      expect(ids(last.body.items)).toEqual(["63", "64", "65", "66", "67", "68", "69", "70", "71", "72"]);

      const big = await catalog.get<ProductList>("/api/catalog/products?pageSize=48&page=9007199254740991");
      expect(big.body).toMatchObject({ total: 70, page: 2, pageCount: 2 });
      expect(big.body.items).toHaveLength(22);

      const empty = await catalog.get<ProductList>("/api/catalog/products?q=xylophone&page=5");
      expect(empty.body).toEqual({ items: [], total: 0, page: 1, pageCount: 1, facets: { types: {} } });
    });

    it("takes pageSize from 1 to 48", async () => {
      expect((await catalog.get<ProductList>("/api/catalog/products?pageSize=48")).body.items).toHaveLength(48);
      expect((await catalog.get<ProductList>("/api/catalog/products?pageSize=1")).body).toMatchObject({
        pageCount: 70,
        items: [{ id: "3" }],
      });
      for (const pageSize of ["49", "0", "1.5", "abc"]) {
        const { status, cacheControl, body } = await catalog.get<ErrorEnvelope>(
          `/api/catalog/products?pageSize=${pageSize}`
        );
        expect(status, pageSize).toBe(400);
        expect(cacheControl, pageSize).toBe(PRIVATE_NO_STORE);
        expect(body.error.code, pageSize).toBe("validation_failed");
        expect(issuePaths(body), pageSize).toEqual(["pageSize"]);
      }
    });

    it("counts facets.types over every filter but type, within the path", async () => {
      const speakers = await catalog.get<ProductList>("/api/catalog/products?path=electronics/audio&type=speakers");
      expect(ids(speakers.body.items)).toEqual(["9", "10", "11"]);
      expect(speakers.body.total).toBe(3);
      expect(speakers.body.facets.types).toEqual({ headphones: 6, speakers: 3, turntables: 1, amplifiers: 2 });

      // deals=1 narrows the counts too: of the audio deals, product 1 is archived; 9 and 11 are speakers.
      const onSale = "/api/catalog/products?path=electronics/audio&type=speakers&deals=1";
      const deals = await catalog.get<ProductList>(onSale);
      expect(ids(deals.body.items)).toEqual(["9", "11"]);
      expect(deals.body.facets.types).toEqual({ speakers: 2 });
    });

    it("repeats type for several types, and an unknown one matches nothing", async () => {
      const { body } = await catalog.get<ProductList>("/api/catalog/products?type=headphones&type=amplifiers");
      expect(ids(body.items)).toEqual(["3", "4", "5", "6", "7", "8", "13", "14"]);
      const unknown = await catalog.get<ProductList>("/api/catalog/products?type=nothing-like-it");
      expect(unknown.status).toBe(200);
      expect(unknown.body.total).toBe(0);
    });

    it("matches nothing for a q term or a type with a NUL, which no product's text can hold", async () => {
      // As web-kit's includes() finds no "\0", rather than Postgres refusing the bound value (a 500).
      for (const q of ["%00", "head%00phone", "headphone%20%00", "%00s"]) {
        for (const sort of ["relevance", "price-asc"]) {
          const { status, cacheControl, body } = await catalog.get(`/api/catalog/products?q=${q}&sort=${sort}`);
          expect(status, q).toBe(200);
          expect(cacheControl, q).toBe(PUBLIC_READ);
          expect(body, q).toEqual({ items: [], total: 0, page: 1, pageCount: 1, facets: { types: {} } });
        }
      }
      // Such a type is an unknown one: alone it lists nothing, over the same facets; next to others it changes nothing.
      const nul = await catalog.get<ProductList>("/api/catalog/products?type=%00&type=a%00b");
      expect(nul.status).toBe(200);
      expect(nul.body).toEqual((await catalog.get("/api/catalog/products?type=nothing-like-it")).body);
      const mixed = await catalog.get<ProductList>("/api/catalog/products?type=headphones&type=%00");
      expect(mixed.body).toEqual((await catalog.get("/api/catalog/products?type=headphones")).body);
      expect(mixed.body.total).toBe(6);
    });

    it("matches % and _ as plain characters, never as LIKE wildcards", async () => {
      const search = async (q: string) =>
        ids((await catalog.get<ProductList>(`/api/catalog/products?q=${encodeURIComponent(q)}`)).body.items);
      // Product 70 is now "Dot_Grid Notebook, 100% recycled".
      expect(await search("%")).toEqual(["70"]);
      expect(await search("_")).toEqual(["70"]);
      expect(await search("0%")).toEqual(["70"]);
      // As LIKE patterns these would match "100" and "100%".
      expect(await search("1_0")).toEqual([]);
      expect(await search("1%")).toEqual([]);
    });

    it("takes min and max of any size without failing", async () => {
      const total = async (query: string) =>
        (await catalog.get<ProductList>(`/api/catalog/products?${query}`)).body.total;
      expect(await total("min=2147483648")).toBe(0);
      expect(await total("min=9007199254740991")).toBe(0);
      expect(await total("max=9007199254740991")).toBe(70);
      expect(await total("min=1&max=2147483648")).toBe(70);
      // Numbers in any notation the schema accepts reach Postgres intact: every rating is at least 3.4.
      expect(await total("rating=1e-7")).toBe(70);
      expect(await total("max=1e3")).toBe(1); // product 51, at $8.00
    });

    it("validates the query with api.md's strict schema", async () => {
      const cases: [query: string, path: string][] = [
        ["types=headphones", ""], // the skeleton's parameter: now type, repeated
        ["min=19.99", "min"], // cents, not dollars
        ["min=0", "min"],
        ["max=abc", "max"],
        ["rating=0", "rating"],
        ["rating=-4", "rating"],
        ["deals=true", "deals"],
        ["sort=popular", "sort"],
        ["path=Electronics", "path"],
        ["path=electronics/audio/headphones/extra", "path"],
        ["path=/electronics", "path"],
        [`q=${"a".repeat(101)}`, "q"],
        ["q=a&q=b", "q"],
        ["type=", "type.0"],
        [`type=${"a".repeat(51)}`, "type.0"],
        [Array.from({ length: 21 }, (_, index) => `type=t${index}`).join("&"), "type"],
        ["page=0", "page"],
      ];
      for (const [query, path] of cases) {
        const { status, cacheControl, body } = await catalog.get<ErrorEnvelope>(`/api/catalog/products?${query}`);
        expect(status, query).toBe(400);
        expect(cacheControl, query).toBe(PRIVATE_NO_STORE);
        expect(body.error.code, query).toBe("validation_failed");
        expect(issuePaths(body), query).toEqual([path]);
      }
      // q is trimmed before its length is checked.
      const padded = await catalog.get(`/api/catalog/products?q=${encodeURIComponent(` ${"a".repeat(100)} `)}`);
      expect(padded.status).toBe(200);
    });
  });

  describe("caching and the documented shapes", () => {
    const publicReads = [
      "/api/catalog/departments",
      "/api/catalog/products",
      "/api/catalog/products/batch?ids=15,1",
      "/api/catalog/products/15",
      "/api/catalog/products/1",
      "/api/catalog/search/refine?q=lamp",
    ];

    it("sends every public read's 200 as public, max-age=30, stale-while-revalidate=60", async () => {
      expect(PUBLIC_READ).toBe("public, max-age=30, stale-while-revalidate=60");
      for (const path of publicReads) {
        const { status, cacheControl } = await catalog.get(path);
        expect(status, path).toBe(200);
        expect(cacheControl, path).toBe(PUBLIC_READ);
      }
    });

    it("sends their errors as private, no-store", async () => {
      expect(PRIVATE_NO_STORE).toBe("private, no-store");
      for (const [path, expected] of [
        ["/api/catalog/products?pageSize=49", 400],
        ["/api/catalog/products/batch", 400],
        ["/api/catalog/products/2", 404],
        ["/api/catalog/products/abc", 404],
        ["/api/catalog/products/%zz", 404],
        ["/api/catalog/products/15?full=1", 400],
        ["/api/catalog/departments?depth=1", 400],
        ["/api/catalog/search/refine", 400],
      ] as const) {
        const { status, cacheControl } = await catalog.get(path);
        expect(status, path).toBe(expected);
        expect(cacheControl, path).toBe(PRIVATE_NO_STORE);
      }
    });

    it("answers with the bodies openapi.json documents", async () => {
      const { list, batch, detail } = productsRoutes.routes;
      const cases: [path: string, schema: z.ZodType][] = [
        ["/api/catalog/products?q=s&pageSize=48", list.responses[200].schema],
        ["/api/catalog/products/batch?ids=1,6,15,999", batch.responses[200].schema],
        ["/api/catalog/products/1", detail.responses[200].schema],
        ["/api/catalog/products/11", detail.responses[200].schema],
        ["/api/catalog/products/abc", detail.responses[404].schema],
        ["/api/catalog/products/15?full=1", detail.responses[400].schema],
        ["/api/catalog/products?pageSize=49", list.responses[400].schema],
      ];
      for (const [path, schema] of cases) {
        const { body } = await catalog.get(path);
        // Parsing strips undocumented keys, so the result equals the body only if every field is documented.
        expect(schema.parse(body), path).toEqual(body);
      }
    });
  });
});

describe("public product reads when catalog_db is slow or unreachable", () => {
  const env = envSchema.parse({ NODE_ENV: "test", GIT_SHA: "abc1234" });
  const logger = createLogger("catalog-service", { level: "silent" });

  it("answers a malformed id with 404 before any query runs", async () => {
    // Nothing listens on port 1, so any query would fail: a 404 means none ran.
    const pool = createPool("postgres://catalog_test:unused@127.0.0.1:1/catalog_db", { connectionTimeoutMs: 1_000 });
    const served = await serve(createApp({ env, logger, pool, db: createDb(pool) }));
    try {
      for (const id of ["abc", "0", "1234567890", ...UNDECODABLE_IDS]) {
        const response = await fetch(`${served.base}/api/catalog/products/${id}`);
        expect(response.status, id).toBe(404);
        expect(await response.json(), id).toEqual(NOT_FOUND);
      }
      // So is a query string the route doesn't take.
      expect((await fetch(`${served.base}/api/catalog/products/15?full=1`)).status).toBe(400);
      // A well-formed id does query, and fails as an unexpected error: private, no-store like any other.
      const failed = await fetch(`${served.base}/api/catalog/products/15`);
      expect(failed.status).toBe(500);
      expect(failed.headers.get("cache-control")).toBe(PRIVATE_NO_STORE);
    } finally {
      await served.close();
      await pool.end();
    }
  });

  describe("with products locked", () => {
    let catalog: Catalog;
    let impatient: Served;
    let pool: Pool;
    let locker: Client;

    beforeAll(async () => {
      catalog = await startCatalog();
      // The same database, through a pool whose statements give up after 200 ms.
      pool = createPool(catalog.database.url, { max: 2, statementTimeoutMs: 200 });
      impatient = await serve(createApp({ env, logger, pool, db: createDb(pool) }));
      locker = new Client({ connectionString: catalog.database.url });
      await locker.connect();
    });

    afterAll(async () => {
      await locker?.end();
      await impatient?.close();
      await pool?.end();
      await catalog?.close();
    });

    it("answers 503 db_busy with Retry-After: 5, private, no-store, when a read times out", async () => {
      await locker.query("BEGIN");
      try {
        await locker.query("LOCK TABLE products IN ACCESS EXCLUSIVE MODE");
        const response = await fetch(`${impatient.base}/api/catalog/products/15`);
        expect(response.status).toBe(503);
        expect(response.headers.get("retry-after")).toBe("5");
        expect(response.headers.get("cache-control")).toBe(PRIVATE_NO_STORE);
        expect(((await response.json()) as ErrorEnvelope).error.code).toBe("db_busy");
      } finally {
        await locker.query("ROLLBACK");
      }
      // Once the lock is gone the same read is a public 200 again.
      const response = await fetch(`${impatient.base}/api/catalog/products/15`);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe(PUBLIC_READ);
    });
  });
});
