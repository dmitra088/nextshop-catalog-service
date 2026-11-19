import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PRIVATE_NO_STORE, PUBLIC_READ } from "../src/http/cache.js";
import { searchRoutes } from "../src/modules/search/search.routes.js";
import type { Refine } from "../src/modules/search/search.schema.js";
import { searchTerms } from "../src/modules/search/search.terms.js";
import { startCatalog, type Catalog, type ErrorEnvelope } from "./support/catalog.js";

describe("searchTerms", () => {
  it("trims, lower-cases and splits q on whitespace, as web-kit's matchesQuery does", () => {
    expect(searchTerms("  Wireless\tHEADPHONES \n kit ")).toEqual(["wireless", "headphones", "kit"]);
    expect(searchTerms("Children's")).toEqual(["children's"]);
    expect(searchTerms("s")).toEqual(["s"]);
    expect(searchTerms("")).toEqual([]);
    expect(searchTerms(" \t ")).toEqual([]);
    // A NUL isn't whitespace, so it stays in its term, which then matches nothing (termConditions).
    expect(searchTerms("Lamp\u0000 desk")).toEqual(["lamp\u0000", "desk"]);
  });
});

describe("GET /api/catalog/search/refine", () => {
  let catalog: Catalog;

  const refine = (q: string) => catalog.get<Refine>(`/api/catalog/search/refine?q=${encodeURIComponent(q)}`);

  beforeAll(async () => {
    catalog = await startCatalog();
    // Two of the nine "headphone" matches, and the Ceramic Table Lamp: home's only Lumen product.
    await catalog.database.pool.query("UPDATE products SET status = 'archived' WHERE id IN (1, 31)");
    await catalog.database.pool.query("UPDATE products SET status = 'draft' WHERE id = 2");
  });

  afterAll(async () => {
    await catalog?.close();
  });

  it("counts active products only", async () => {
    const { status, cacheControl, body } = await refine("headphone");
    expect(status).toBe(200);
    expect(cacheControl).toBe(PUBLIC_READ);
    expect(body).toEqual({ departments: [{ slug: "electronics", name: "Electronics", count: 7 }] });
  });

  it("leaves out a department whose matches are all hidden", async () => {
    // Seeded: electronics 4, home 1 (the lamp), health 1.
    expect((await refine("lumen")).body).toEqual({
      departments: [
        { slug: "electronics", name: "Electronics", count: 4 },
        { slug: "health", name: "Health", count: 1 },
      ],
    });
  });

  it("filters by q only and lists departments in taxonomy order, not by count", async () => {
    const { body } = await refine("s");
    expect(body.departments.map((department) => department.slug)).toEqual([
      "electronics",
      "home",
      "apparel",
      "beauty",
      "sports",
      "grocery",
      "toys",
      "books",
      "garden",
      "pets",
      "health",
      "office",
    ]);
    // Every active product: 72 seeded, less the three hidden ones.
    expect(body.departments.reduce((total, department) => total + department.count, 0)).toBe(69);
    expect(searchRoutes.routes.refine.responses[200].schema.parse(body)).toEqual(body);
  });

  it("answers an empty list when nothing matches", async () => {
    expect((await refine("xylophone")).body).toEqual({ departments: [] });
  });

  it("matches nothing for a term with a NUL, which no product's text can hold", async () => {
    for (const q of ["\u0000", "lamp\u0000", "lumen \u0000", "\u0000s"]) {
      const { status, cacheControl, body } = await refine(q);
      expect(status, JSON.stringify(q)).toBe(200);
      expect(cacheControl, JSON.stringify(q)).toBe(PUBLIC_READ);
      expect(body, JSON.stringify(q)).toEqual({ departments: [] });
    }
  });

  it("requires q, 1 to 100 characters once trimmed", async () => {
    for (const [query, path] of [
      ["", "q"],
      ["?q=", "q"],
      ["?q=%20%20%09", "q"],
      [`?q=${"a".repeat(101)}`, "q"],
      ["?q=a&q=b", "q"],
      ["?q=lamp&sort=rating", ""],
    ] as const) {
      const { status, cacheControl, body } = await catalog.get<ErrorEnvelope>(`/api/catalog/search/refine${query}`);
      expect(status, query).toBe(400);
      expect(cacheControl, query).toBe(PRIVATE_NO_STORE);
      expect(body.error.code, query).toBe("validation_failed");
      expect(body.error.issues?.map((issue) => issue.path), query).toEqual([path]);
    }
    expect((await refine(` ${"a".repeat(100)} `)).status).toBe(200);
  });
});
