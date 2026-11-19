import { and, asc, count, desc, eq, gte, inArray, isNotNull, lte, ne, sql, type SQL } from "drizzle-orm";
import type { Database, Executor } from "../../db/client.js";
import { productColours, productSearch, type ProductSearchRow } from "../../db/schema.js";
import { containsNul } from "../../db/text.js";
import { termConditions } from "../search/search.terms.js";
import type { Colour, PublicStatus, Sort } from "./products.schema.js";

/**
 * What a Product is built from: the product, its taxonomy path from the view, and (separately) its colours. The admin
 * module selects these plus the timestamps.
 */
export const PRODUCT_COLUMNS = {
  id: productSearch.id,
  name: productSearch.name,
  brand: productSearch.brand,
  priceCents: productSearch.priceCents,
  compareAtCents: productSearch.compareAtCents,
  rating: productSearch.rating,
  reviewCount: productSearch.reviewCount,
  stock: productSearch.stock,
  status: productSearch.status,
  imageUrl: productSearch.imageUrl,
  departmentSlug: productSearch.departmentSlug,
  categorySlug: productSearch.categorySlug,
  subcategorySlug: productSearch.subcategorySlug,
};

export type ProductRow = Pick<ProductSearchRow, keyof typeof PRODUCT_COLUMNS>;
export type PublicProductRow = Omit<ProductRow, "status"> & { status: PublicStatus };

/** Drafts are visible to admins only: every public read answers them as if they didn't exist. */
export const isPublicRow = (row: ProductRow): row is PublicProductRow => row.status !== "draft";

/** A listing's filters (api.md, GET /products steps 1 to 3) in catalog_db's terms. An absent one filters nothing. */
export type ProductFilter = {
  department?: string | undefined;
  category?: string | undefined;
  subcategory?: string | undefined;
  /** From searchTerms(q): every one must match. */
  terms: readonly string[];
  minCents?: number | undefined;
  maxCents?: number | undefined;
  minRating?: number | undefined;
  /** deals=1: on sale, so compare_at_cents is set. */
  dealsOnly: boolean;
  /** Subcategory slugs. An unknown one matches nothing. */
  types: readonly string[];
};

export type ProductOrder = {
  sort: Sort;
  /** The whole q, trimmed and lower-cased, which relevance looks for in the name; "" without a q. */
  q: string;
};

/**
 * api.md's ORDER BY for each sort but relevance with a q. Each one ends in id, unique, so pages never overlap or skip
 * a product, and ties fall back to id order, as web-kit's stable sort over its id-ordered catalog does.
 */
const ORDER_BY = {
  relevance: [asc(productSearch.id)],
  "price-asc": [asc(productSearch.priceCents), asc(productSearch.id)],
  "price-desc": [desc(productSearch.priceCents), asc(productSearch.id)],
  rating: [desc(productSearch.rating), desc(productSearch.reviewCount), asc(productSearch.id)],
  newest: [desc(productSearch.id)],
  reviews: [desc(productSearch.reviewCount), asc(productSearch.id)],
} satisfies Record<Sort, SQL[]>;

function orderBy({ sort, q }: ProductOrder): SQL[] {
  // No name holds a NUL (nor could the q be bound), so relevance is id order then. Such a q matches nothing anyway.
  if (sort !== "relevance" || q === "" || containsNul(q)) return ORDER_BY[sort];
  // Names that contain the whole q come first: false sorts before true, hence DESC.
  return [sql`(strpos(lower(${productSearch.name}), ${q}) > 0) DESC`, asc(productSearch.id)];
}

/**
 * min and max may be any positive safe integer (api.md caps neither). Next to price_cents, Postgres would type the
 * parameter as integer and fail the query on one above 2,147,483,647 (22003, a 500), so they're cast to bigint.
 */
const asBigint = (cents: number): SQL => sql`${cents}::bigint`;

/**
 * The colours of `ids` in swatch order, by product id; a product without colours has no entry. On `db` or inside a
 * transaction, so an admin write can answer with exactly the colours it wrote.
 */
export async function coloursOf(db: Executor, ids: readonly number[]): Promise<Map<number, Colour[]>> {
  const colours = new Map<number, Colour[]>();
  if (ids.length === 0) return colours;
  const rows = await db
    .select({ productId: productColours.productId, name: productColours.name, hex: productColours.hex })
    .from(productColours)
    .where(inArray(productColours.productId, [...ids]))
    .orderBy(asc(productColours.productId), asc(productColours.position));
  for (const { productId, name, hex } of rows) {
    const list = colours.get(productId);
    if (list) list.push({ name, hex });
    else colours.set(productId, [{ name, hex }]);
  }
  return colours;
}

/** Steps 1 and 2, the base set: active products within the path's scope that pass every filter except type. */
function baseSet(filter: ProductFilter): SQL | undefined {
  const { department, category, subcategory, minCents, maxCents, minRating } = filter;
  return and(
    eq(productSearch.status, "active"),
    department === undefined ? undefined : eq(productSearch.departmentSlug, department),
    category === undefined ? undefined : eq(productSearch.categorySlug, category),
    subcategory === undefined ? undefined : eq(productSearch.subcategorySlug, subcategory),
    ...termConditions(filter.terms),
    minCents === undefined ? undefined : gte(productSearch.priceCents, asBigint(minCents)),
    maxCents === undefined ? undefined : lte(productSearch.priceCents, asBigint(maxCents)),
    minRating === undefined ? undefined : gte(productSearch.rating, minRating),
    filter.dealsOnly ? isNotNull(productSearch.compareAtCents) : undefined
  );
}

/** Step 3 on top of the base set: with types, the product's subcategory must be one of them. */
function listed(filter: ProductFilter): SQL | undefined {
  const { types } = filter;
  if (types.length === 0) return baseSet(filter);
  // A type with a NUL names no subcategory, and Postgres couldn't bind it: like any unknown value it matches nothing,
  // so only the others are looked for, and with none left nothing is listed.
  const slugs = types.filter((type) => !containsNul(type));
  return and(baseSet(filter), slugs.length === 0 ? sql`false` : inArray(productSearch.subcategorySlug, slugs));
}

/** Data access for public product reads, over the product_search view. Only this layer talks to Drizzle. */
export class ProductsRepository {
  constructor(private readonly db: Database) {}

  /** Step 4, the listing's total: run first, so the page can be clamped before it is read. */
  async count(filter: ProductFilter): Promise<number> {
    const [row] = await this.db.select({ total: count() }).from(productSearch).where(listed(filter));
    return row?.total ?? 0;
  }

  /** Steps 5 and 6: one page of the listing. */
  async page(
    filter: ProductFilter,
    order: ProductOrder,
    { offset, limit }: { offset: number; limit: number }
  ): Promise<PublicProductRow[]> {
    const rows = await this.db
      .select(PRODUCT_COLUMNS)
      .from(productSearch)
      .where(listed(filter))
      .orderBy(...orderBy(order))
      .limit(limit)
      .offset(offset);
    // A no-op (the base set is active products only) that tells the type checker so.
    return rows.filter(isPublicRow);
  }

  /**
   * Step 7, facets.types: the base set without the type filter, counted per subcategory slug, so the Type facet's
   * counts follow the other filters. Products on a category leaf have no subcategory and aren't counted.
   */
  async typeCounts(filter: ProductFilter): Promise<[slug: string, count: number][]> {
    const rows = await this.db
      .select({ slug: productSearch.subcategorySlug, count: count() })
      .from(productSearch)
      .where(and(baseSet(filter), isNotNull(productSearch.subcategorySlug)))
      .groupBy(productSearch.subcategorySlug)
      .orderBy(asc(productSearch.subcategorySlug));
    return rows.flatMap(({ slug, count: n }): [string, number][] => (slug === null ? [] : [[slug, n]]));
  }

  /** GET /products/:id: an active or archived product. A draft reads as missing. */
  async visibleById(id: number): Promise<PublicProductRow | undefined> {
    const rows = await this.db
      .select(PRODUCT_COLUMNS)
      .from(productSearch)
      .where(and(eq(productSearch.id, id), ne(productSearch.status, "draft")));
    return rows.find(isPublicRow);
  }

  /** The batch: whichever of `ids` exist, in any status and any order; the service flags or drops each. */
  byIds(ids: readonly number[]): Promise<ProductRow[]> {
    return this.db
      .select(PRODUCT_COLUMNS)
      .from(productSearch)
      .where(inArray(productSearch.id, [...ids]));
  }

  /** The colours of `ids` in swatch order, by product id. A product without colours has no entry. */
  coloursOf(ids: readonly number[]): Promise<Map<number, Colour[]>> {
    return coloursOf(this.db, ids);
  }
}
