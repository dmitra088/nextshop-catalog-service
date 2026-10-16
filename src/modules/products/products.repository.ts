import { and, arrayOverlaps, asc, desc, gte, ilike, isNotNull, lte, or, sql, type SQL } from "drizzle-orm";
import type { Database } from "../../db/client.js";
import { products, type Product } from "../../db/schema.js";
import { PAGE_SIZE, type ListProductsQuery } from "./products.schema.js";

const ORDER = {
  relevance: [desc(products.reviewCount)],
  "price-asc": [asc(products.priceCents)],
  "price-desc": [desc(products.priceCents)],
  rating: [desc(products.rating), desc(products.reviewCount)],
  newest: [desc(products.createdAt)],
} satisfies Record<ListProductsQuery["sort"], SQL[]>;

/** Escapes LIKE wildcards so a search for "50%" matches literally. */
const likeLiteral = (value: string) => value.replace(/[\\%_]/g, "\\$&");

/** Data access for products. Only this layer talks to Drizzle. */
export class ProductsRepository {
  constructor(private readonly db: Database) {}

  /** Draft of the Phase 2 listing query (nothing calls it yet). */
  list(query: ListProductsQuery): Promise<Product[]> {
    const pattern = `%${likeLiteral(query.q)}%`;
    const where = and(
      query.q ? or(ilike(products.name, pattern), ilike(products.brand, pattern)) : undefined,
      query.path ? sql`${products.path}[1:${query.path.split("/").length}] = ${query.path.split("/")}` : undefined,
      query.types.length > 0 ? arrayOverlaps(products.path, query.types) : undefined,
      query.min !== undefined ? gte(products.priceCents, Math.round(query.min * 100)) : undefined,
      query.max !== undefined ? lte(products.priceCents, Math.round(query.max * 100)) : undefined,
      query.rating !== undefined ? gte(products.rating, query.rating) : undefined,
      query.deals ? isNotNull(products.compareAtCents) : undefined
    );

    return this.db
      .select()
      .from(products)
      .where(where)
      .orderBy(...ORDER[query.sort])
      .limit(PAGE_SIZE)
      .offset((query.page - 1) * PAGE_SIZE);
  }
}
