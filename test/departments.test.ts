import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PRIVATE_NO_STORE } from "../src/http/cache.js";
import { taxonomyRoutes } from "../src/modules/taxonomy/taxonomy.routes.js";
import type { DepartmentsResponse } from "../src/modules/taxonomy/taxonomy.schema.js";
import { startCatalog, type Catalog } from "./support/catalog.js";

/** The seeded tree with web-kit 0.1.0's counts, every product active (test/fixtures/catalog-parity.json). */
const SEEDED = (
  JSON.parse(readFileSync(new URL("./fixtures/catalog-parity.json", import.meta.url), "utf8")) as {
    departments: { expected: DepartmentsResponse };
  }
).departments.expected;

/**
 * The products this file hides, with their seeded paths: archived and draft products under a subcategory and on a
 * category leaf, the only turntable, and every product of the office department.
 */
const HIDDEN = [
  { id: 1, status: "archived", path: ["electronics", "audio", "headphones"] },
  { id: 2, status: "draft", path: ["electronics", "audio", "headphones"] },
  { id: 12, status: "archived", path: ["electronics", "audio", "turntables"] },
  { id: 27, status: "draft", path: ["home", "kitchen"] },
  { id: 70, status: "archived", path: ["office", "stationery"] },
  { id: 71, status: "draft", path: ["office", "desk"] },
  { id: 72, status: "archived", path: ["office", "printers"] },
] as const;

function bySlug<T extends { slug: string }>(nodes: T[], slug: string | undefined): T {
  const node = nodes.find((candidate) => candidate.slug === slug);
  if (!node) throw new Error(`no node ${slug} in the seeded tree`);
  return node;
}

/** The seeded tree with every hidden product taken off its department, its category and its subcategory. */
function seededWithoutHidden(): DepartmentsResponse {
  const tree = structuredClone(SEEDED);
  for (const { path } of HIDDEN) {
    const [departmentSlug, categorySlug, subcategorySlug] = path;
    const department = bySlug(tree.departments, departmentSlug);
    const category = bySlug(department.categories, categorySlug);
    department.count -= 1;
    category.count -= 1;
    if (subcategorySlug !== undefined) bySlug(category.subcategories, subcategorySlug).count -= 1;
  }
  return tree;
}

describe("GET /api/catalog/departments", () => {
  let catalog: Catalog;

  const departments = async () => {
    const { status, body } = await catalog.get<DepartmentsResponse>("/api/catalog/departments");
    expect(status).toBe(200);
    return body;
  };

  const setStatus = async (ids: readonly number[], status: string) => {
    await catalog.database.pool.query("UPDATE products SET status = $1, updated_at = now() WHERE id = ANY($2)", [
      status,
      ids,
    ]);
  };

  beforeAll(async () => {
    catalog = await startCatalog();
  });

  afterAll(async () => {
    await catalog?.close();
  });

  it("counts the seeded catalog at all three levels, as documented", async () => {
    const body = await departments();
    expect(body).toEqual(SEEDED);
    expect(taxonomyRoutes.routes.departments.responses[200].schema.parse(body)).toEqual(body);
  });

  it("takes no query string: any key is a 400 validation_failed, as documented", async () => {
    const { status, cacheControl, body } = await catalog.get("/api/catalog/departments?depth=1");
    expect(status).toBe(400);
    expect(cacheControl).toBe(PRIVATE_NO_STORE);
    expect(body).toEqual({
      error: {
        code: "validation_failed",
        message: "Some fields are missing or invalid.",
        issues: [{ location: "query", path: "", message: 'Unrecognized key: "depth"', code: "unrecognized_keys" }],
      },
    });
    expect(taxonomyRoutes.routes.departments.responses[400].schema.parse(body)).toEqual(body);
  });

  describe("with archived and draft products", () => {
    beforeAll(async () => {
      for (const status of ["archived", "draft"] as const) {
        await setStatus(
          HIDDEN.filter((product) => product.status === status).map((product) => product.id),
          status
        );
      }
    });

    it("counts neither at any level", async () => {
      const body = await departments();
      expect(body).toEqual(seededWithoutHidden());
      const electronics = bySlug(body.departments, "electronics");
      expect(electronics.count).toBe(23);
      expect(bySlug(electronics.categories, "audio")).toMatchObject({ count: 11 });
      expect(bySlug(bySlug(electronics.categories, "audio").subcategories, "headphones").count).toBe(6);
      expect(bySlug(bySlug(body.departments, "home").categories, "kitchen").count).toBe(1);
    });

    it("still lists the subcategories, categories and departments left with none", async () => {
      const body = await departments();
      const audio = bySlug(bySlug(body.departments, "electronics").categories, "audio");
      expect(bySlug(audio.subcategories, "turntables")).toEqual({ slug: "turntables", name: "Turntables", count: 0 });
      expect(bySlug(body.departments, "office")).toEqual({
        slug: "office",
        name: "Office",
        featured: false,
        count: 0,
        categories: [
          { slug: "stationery", name: "Stationery", count: 0, subcategories: [] },
          { slug: "desk", name: "Desk accessories", count: 0, subcategories: [] },
          { slug: "printers", name: "Printers & ink", count: 0, subcategories: [] },
        ],
      });
      // The tree itself never changes: the same nodes, in the same order.
      const slugs = (tree: DepartmentsResponse) =>
        tree.departments.map((department) => [
          department.slug,
          department.categories.map((category) => [category.slug, category.subcategories.map(({ slug }) => slug)]),
        ]);
      expect(slugs(body)).toEqual(slugs(SEEDED));
    });

    it("counts them again once they are active", async () => {
      await setStatus(
        HIDDEN.map((product) => product.id),
        "active"
      );
      expect(await departments()).toEqual(SEEDED);
    });
  });
});
