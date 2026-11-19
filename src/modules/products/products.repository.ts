import { and, asc, desc, eq, gte, inArray, isNotNull, lte, sql, type SQL } from "drizzle-orm";
import type { Database } from "../../db/client.js";
import { productSearch, type ProductSearchRow } from "../../db/schema.js";
import { PAGE_SIZE, type ListProductsQuery } from "./products.schema.js";

/** Tie-breaks end in id, which reproduces web-kit's stable sort over the catalog's id order (database.md). */
const ORDER = {
  relevance: [asc(productSearch.id)],
  "price-asc": [asc(productSearch.priceCents), asc(productSearch.id)],
  "price-desc": [desc(productSearch.priceCents), asc(productSearch.id)],
  rating: [desc(productSearch.rating), desc(productSearch.reviewCount), asc(productSearch.id)],
  newest: [desc(productSearch.id)],
} satisfies Record<ListProductsQuery["sort"], SQL[]>;

/** web-kit's matchesQuery terms: every term must match the search text, as typed or without a trailing "s". */
const termConditions = (q: string): SQL[] =>
  q
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map(
      (term) =>
        sql`(strpos(${productSearch.searchText}, ${term}) > 0 OR strpos(${productSearch.searchText}, ${term.replace(/s$/, "")}) > 0)`
    );

/** Data access for products. Only this layer talks to Drizzle. */
export class ProductsRepository {
  constructor(private readonly db: Database) {}

  /**
   * Draft of the listing query (nothing calls it yet; B2's reads slice replaces the request schema with api.md's,
   * where min and max arrive in cents and pageSize is a parameter).
   */
  list(query: ListProductsQuery): Promise<ProductSearchRow[]> {
    const [department, category, subcategory] = query.path?.split("/") ?? [];
    const q = query.q.trim().toLowerCase();
    const where = and(
      eq(productSearch.status, "active"),
      department ? eq(productSearch.departmentSlug, department) : undefined,
      category ? eq(productSearch.categorySlug, category) : undefined,
      subcategory ? eq(productSearch.subcategorySlug, subcategory) : undefined,
      ...termConditions(q),
      query.min !== undefined ? gte(productSearch.priceCents, Math.round(query.min * 100)) : undefined,
      query.max !== undefined ? lte(productSearch.priceCents, Math.round(query.max * 100)) : undefined,
      query.rating !== undefined ? gte(productSearch.rating, query.rating) : undefined,
      query.deals ? isNotNull(productSearch.compareAtCents) : undefined,
      query.types.length > 0 ? inArray(productSearch.subcategorySlug, query.types) : undefined
    );
    // Relevance with a query: products whose name contains it come first.
    const order =
      query.sort === "relevance" && q
        ? [sql`(strpos(lower(${productSearch.name}), ${q}) > 0) DESC`, asc(productSearch.id)]
        : ORDER[query.sort];

    return this.db
      .select()
      .from(productSearch)
      .where(where)
      .orderBy(...order)
      .limit(PAGE_SIZE)
      .offset((query.page - 1) * PAGE_SIZE);
  }
}
