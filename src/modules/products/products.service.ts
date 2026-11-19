import { AppError, paginate } from "@dmitra088/nextshop-service-kit";
import { searchTerms } from "../search/search.terms.js";
import {
  isPublicRow,
  type ProductFilter,
  type ProductRow,
  type ProductsRepository,
  type PublicProductRow,
} from "./products.repository.js";
import type { Batch, Colour, ListProductsQuery, Product, ProductList } from "./products.schema.js";

/** A product's taxonomy path as slugs: two for a product on a category leaf, three under a subcategory. */
export const productPath = (row: Pick<ProductRow, "departmentSlug" | "categorySlug" | "subcategorySlug">): string[] =>
  row.subcategorySlug === null
    ? [row.departmentSlug, row.categorySlug]
    : [row.departmentSlug, row.categorySlug, row.subcategorySlug];

/** api.md's Product for a product_search row and the colours read for its page. */
export function toProduct(row: PublicProductRow, colours: ReadonlyMap<number, readonly Colour[]>): Product {
  return {
    id: String(row.id),
    name: row.name,
    brand: row.brand,
    priceCents: row.priceCents,
    compareAtCents: row.compareAtCents,
    currency: "USD",
    rating: row.rating,
    reviewCount: row.reviewCount,
    path: productPath(row),
    colours: [...(colours.get(row.id) ?? [])],
    imageUrl: row.imageUrl,
    status: row.status,
    stock: row.stock,
  };
}

/** The request's filters in catalog_db's terms: path slugs, search terms, cents, the on-sale flag, types. */
function listingFilter(query: ListProductsQuery): ProductFilter {
  const [department, category, subcategory] = query.path?.split("/") ?? [];
  return {
    department,
    category,
    subcategory,
    terms: searchTerms(query.q),
    minCents: query.min,
    maxCents: query.max,
    minRating: query.rating,
    dealsOnly: query.deals === "1",
    types: query.type,
  };
}

const notFound = () => new AppError(404, "not_found", "Not found.");

/** Business rules for the public product reads. Talks to the repository, never to Express. */
export class ProductsService {
  constructor(private readonly products: ProductsRepository) {}

  /**
   * GET /products, in api.md's order: the total first, then the page clamped to it (a page past the end is the last
   * page), the page's colours, and the Type facet's counts over the base set.
   */
  async list(query: ListProductsQuery): Promise<ProductList> {
    const filter = listingFilter(query);
    const total = await this.products.count(filter);
    const { page, pageCount, offset, limit } = paginate({ total, page: query.page, pageSize: query.pageSize });
    // q is already trimmed; relevance compares the whole of it, lower-cased like the terms, with each name.
    const order = { sort: query.sort, q: query.q.toLowerCase() };
    const rows = total === 0 ? [] : await this.products.page(filter, order, { offset, limit });
    const colours = await this.products.coloursOf(rows.map((row) => row.id));
    const types = await this.products.typeCounts(filter);
    return {
      items: rows.map((row) => toProduct(row, colours)),
      total,
      page,
      pageCount,
      facets: { types: Object.fromEntries(types) },
    };
  }

  /**
   * GET /products/batch: each id once, in order of first appearance. Active and archived products come back flagged
   * by their status; unknown ids and drafts are listed in `missing`, never answered as an error.
   */
  async batch(ids: readonly number[]): Promise<Batch> {
    const unique = [...new Set(ids)];
    const byId = new Map((await this.products.byIds(unique)).map((row) => [row.id, row]));
    const found: PublicProductRow[] = [];
    const missing: string[] = [];
    for (const id of unique) {
      const row = byId.get(id);
      if (row !== undefined && isPublicRow(row)) found.push(row);
      else missing.push(String(id));
    }
    const colours = await this.products.coloursOf(found.map((row) => row.id));
    return { items: found.map((row) => toProduct(row, colours)), missing };
  }

  /** GET /products/:id: active and archived products with their status; a draft answers 404 like an unknown id. */
  async detail(id: number): Promise<Product> {
    const row = await this.products.visibleById(id);
    if (row === undefined) throw notFound();
    return toProduct(row, await this.products.coloursOf([row.id]));
  }
}
