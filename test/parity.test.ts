import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ProductList } from "../src/modules/products/products.schema.js";
import type { Refine } from "../src/modules/search/search.schema.js";
import type { DepartmentsResponse } from "../src/modules/taxonomy/taxonomy.schema.js";
import { startCatalog, type Catalog } from "./support/catalog.js";

// The public reads against what web-kit 0.1.0 itself computes over the same catalog: test/fixtures/catalog-parity.json
// was written by scripts/generate-seed.mjs with web-kit's own runCatalogQuery, searchCatalog and productsUnder (its
// header documents the layout). Every product is active there, as seeded, so this file changes no rows.

type Query = Record<string, string | string[]>;

type ParityFixture = {
  listings: {
    name: string;
    url: string;
    query: Query;
    expected: Pick<ProductList, "total" | "page" | "pageCount" | "facets"> & { ids: string[] };
  }[];
  popular: { name: string; url: string; query: Query; expected: { ids: string[] } };
  departments: { url: string; expected: DepartmentsResponse };
  refine: { url: string; query: { q: string }; expected: Refine }[];
};

const fixture = JSON.parse(
  readFileSync(new URL("./fixtures/catalog-parity.json", import.meta.url), "utf8")
) as ParityFixture;

/** A URL's query as the fixture writes it: one string per parameter, an array for the repeated `type`. */
function queryOf(url: string): Query {
  const params = new URL(url, "http://catalog.test").searchParams;
  return Object.fromEntries(
    [...new Set(params.keys())].map((key) => [key, key === "type" ? params.getAll(key) : (params.get(key) ?? "")])
  );
}

describe("parity with web-kit 0.1.0's catalog", () => {
  let catalog: Catalog;

  beforeAll(async () => {
    catalog = await startCatalog();
  });

  afterAll(async () => {
    await catalog?.close();
  });

  it("has the cases execution-plan.md asks for, each sending the query it names", () => {
    expect(fixture.listings.length).toBeGreaterThanOrEqual(40);
    expect(fixture.refine.length).toBeGreaterThanOrEqual(5);
    for (const { url, query } of [...fixture.listings, fixture.popular]) {
      expect(url.startsWith("/api/catalog/products"), url).toBe(true);
      expect(queryOf(url), url).toEqual(query);
    }
  });

  it.each(fixture.listings)("GET /products matches runCatalogQuery: $name", async ({ url, expected }) => {
    const { status, body } = await catalog.get<ProductList>(url);
    expect(status).toBe(200);
    expect({
      ids: body.items.map((item) => item.id),
      total: body.total,
      page: body.page,
      pageCount: body.pageCount,
      facets: body.facets,
    }).toEqual(expected);
  });

  it("answers sort=reviews&pageSize=8 with the home page's popular list", async () => {
    expect(fixture.popular.query).toEqual({ sort: "reviews", pageSize: "8" });
    const { status, body } = await catalog.get<ProductList>(fixture.popular.url);
    expect(status).toBe(200);
    expect(body.items.map((item) => item.id)).toEqual(fixture.popular.expected.ids);
    expect(body.total).toBe(72);
  });

  it("answers GET /departments with productsUnder's counts at every level", async () => {
    const { status, body } = await catalog.get<DepartmentsResponse>(fixture.departments.url);
    expect(status).toBe(200);
    expect(body).toEqual(fixture.departments.expected);
  });

  it.each(fixture.refine)("GET /search/refine matches searchCatalog: q=$query.q", async ({ url, expected }) => {
    const { status, body } = await catalog.get<Refine>(url);
    expect(status).toBe(200);
    expect(body).toEqual(expected);
  });
});
