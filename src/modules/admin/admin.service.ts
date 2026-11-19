import { AppError, paginate, type Logger, type ValidationIssue } from "@dmitra088/nextshop-service-kit";
import { retryOnce } from "../../db/retry.js";
import { containsNul } from "../../db/text.js";
import type { Colour } from "../products/products.schema.js";
import { productPath } from "../products/products.service.js";
import type { AdminProductRow, AdminRepository, PathTarget, PriceRow } from "./admin.repository.js";
import {
  LOW_STOCK_LIST_LIMIT,
  type AdminProduct,
  type AdminProductPage,
  type AdminProductsQuery,
  type CatalogStats,
  type ColourInput,
  type CreateProductBody,
  type PatchProductBody,
  type StockBody,
  type StockResult,
} from "./admin.schema.js";

/** api.md's AdminProduct for a product_search row and its colours. */
export function toAdminProduct(row: AdminProductRow, colours: ReadonlyMap<number, readonly Colour[]>): AdminProduct {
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
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Unknown and malformed ids look the same: a 404 never says which (malformed ones never get this far). */
const notFoundError = () => new AppError(404, "not_found", "Not found.");

/** A rule the service checks itself, reported as validate() reports zod's: an issue on the field it concerns. */
const bodyIssue = (path: string, message: string): ValidationIssue => ({
  location: "body",
  path,
  message,
  code: "custom",
});

/** validate()'s own 400, so a client can't tell (and needn't care) which layer refused the field. */
const validationFailed = (issues: ValidationIssue[]) =>
  new AppError(400, "validation_failed", "Some fields are missing or invalid.", { details: { issues } });

const NUL_MESSAGE = "Must not contain a NUL character (U+0000).";

/**
 * Postgres text can't hold a NUL, and the INSERT or UPDATE binding one would fail as a 500 (containsNul), so each of
 * `fields` (issue path → value; undefined when the body left it out) that holds one is refused on the field instead.
 */
function nulIssues(fields: Readonly<Record<string, string | undefined>>): ValidationIssue[] {
  return Object.entries(fields).flatMap(([path, value]) =>
    value !== undefined && containsNul(value) ? [bodyIssue(path, NUL_MESSAGE)] : []
  );
}

/**
 * Products sit only on leaves: a subcategory, or a category without subcategories. ["electronics", "audio"] names a
 * category with types, so it is refused like a path that names nothing. Never left to the foreign key: that would be
 * a 422 for an unknown path, and nothing at all for a category that has subcategories.
 */
function pathIssues(target: PathTarget | undefined): ValidationIssue[] {
  if (target === undefined) return [bodyIssue("path", "No category has this path.")];
  if (!target.isLeaf) return [bodyIssue("path", "This category has subcategories: choose one of them.")];
  return [];
}

/**
 * products_compare_at_above_price, checked here so the answer is a 400 on the field rather than the CHECK's 422:
 * the compare-at price is null, or above the price. `field` is where the issue goes.
 */
function compareAtIssues(
  priceCents: number,
  compareAtCents: number | null,
  field: "compareAtCents" | "priceCents"
): ValidationIssue[] {
  if (compareAtCents === null || compareAtCents > priceCents) return [];
  return [
    field === "compareAtCents"
      ? bodyIssue(field, "Must be above priceCents, or null when the product isn't on sale.")
      : bodyIssue(field, "Must be below the product's compare-at price (compareAtCents)."),
  ];
}

/**
 * PATCH checks the merged values: a new price at or above the stored compare-at price is refused too. The issue goes
 * on compareAtCents when the body sent it, and on the new price when only that was sent.
 */
function mergedPriceIssues(current: PriceRow, patch: PatchProductBody): ValidationIssue[] {
  if (patch.priceCents === undefined && patch.compareAtCents === undefined) return [];
  return compareAtIssues(
    patch.priceCents ?? current.priceCents,
    patch.compareAtCents === undefined ? current.compareAtCents : patch.compareAtCents,
    patch.compareAtCents === undefined ? "priceCents" : "compareAtCents"
  );
}

/**
 * Cart lines and order items refer to a colour by its name, so a product's colour names are unique, ignoring case (the
 * primary key only catches exact repeats). Each repeat gets its own issue, and so does a name with a NUL (nulIssues).
 */
function colourIssues(colours: readonly ColourInput[]): ValidationIssue[] {
  const seen = new Set<string>();
  return colours.flatMap(({ name }, index) => {
    const nul = nulIssues({ [`colours.${index}.name`]: name });
    if (nul.length > 0) return nul;
    const key = name.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      return [];
    }
    return [bodyIssue(`colours.${index}.name`, "Another colour of this product already has this name.")];
  });
}

/** Swatches as product_colours stores them: hex lower-case (product_colours_hex_format), in the order sent. */
const storedColours = (colours: readonly ColourInput[]): Colour[] =>
  colours.map(({ name, hex }) => ({ name, hex: hex.toLowerCase() }));

/** The product as it now stands, read through `admin`: after a write, inside that write's transaction. */
async function readBack(admin: AdminRepository, id: number): Promise<AdminProduct> {
  const row = await admin.byId(id);
  if (row === undefined) throw new Error(`product ${id} vanished inside the transaction that wrote it`);
  return toAdminProduct(row, await admin.coloursOf([id]));
}

/** Who changed the stock, and the request's logger, whose lines carry the request id. */
export type StockAdjuster = { adminId: string; log: Logger };

/** Business rules for the admin routes. Talks to the repository, never to Express. */
export class AdminService {
  constructor(private readonly admin: AdminRepository) {}

  /** GET /admin/products: every status, by id. The total first, then the page clamped to it. */
  async list(query: AdminProductsQuery): Promise<AdminProductPage> {
    const total = await this.admin.count(query.status);
    const { page, pageCount, offset, limit } = paginate({ total, page: query.page, pageSize: query.pageSize });
    const rows = total === 0 ? [] : await this.admin.page(query.status, { offset, limit });
    const colours = await this.admin.coloursOf(rows.map((row) => row.id));
    return { items: rows.map((row) => toAdminProduct(row, colours)), total, page, pageCount };
  }

  /** GET /admin/products/:id: any status, drafts included. */
  async detail(id: number): Promise<AdminProduct> {
    const row = await this.admin.byId(id);
    if (row === undefined) throw notFoundError();
    return toAdminProduct(row, await this.admin.coloursOf([id]));
  }

  /**
   * POST /admin/products: checked before anything is written, then the product and its colours in one transaction.
   * The id comes from the identity column, past the seeded 72.
   */
  async create(body: CreateProductBody): Promise<AdminProduct> {
    const target = await this.admin.pathTarget(body.path);
    const issues = [
      ...nulIssues({ name: body.name, brand: body.brand }),
      ...pathIssues(target),
      ...compareAtIssues(body.priceCents, body.compareAtCents, "compareAtCents"),
      ...colourIssues(body.colours),
    ];
    // pathIssues already reports a missing target; the test is for the type checker.
    if (target === undefined || issues.length > 0) throw validationFailed(issues);
    const { name, brand, priceCents, compareAtCents, status } = body;
    return this.admin.transaction(async (admin) => {
      const id = await admin.insertProduct({ name, brand, categoryId: target.id, priceCents, compareAtCents, status });
      await admin.insertColours(id, storedColours(body.colours));
      return readBack(admin, id);
    });
  }

  /**
   * PATCH /admin/products/:id: only the fields sent change, `colours` replaces the whole list, and updated_at becomes
   * now. One transaction that first locks the row, so the merged price check and the write see the same prices.
   */
  async update(id: number, patch: PatchProductBody): Promise<AdminProduct> {
    return this.admin.transaction(async (admin) => {
      const current = await admin.lockForUpdate(id);
      if (current === undefined) throw notFoundError();
      const target = patch.path === undefined ? undefined : await admin.pathTarget(patch.path);
      const issues = [
        ...nulIssues({ name: patch.name, brand: patch.brand }),
        ...(patch.path === undefined ? [] : pathIssues(target)),
        ...mergedPriceIssues(current, patch),
        ...(patch.colours === undefined ? [] : colourIssues(patch.colours)),
      ];
      if (issues.length > 0) throw validationFailed(issues);
      // Fields the body left out are undefined, and Drizzle leaves undefined fields out of the SET list.
      await admin.updateProduct(id, {
        name: patch.name,
        brand: patch.brand,
        categoryId: target?.id,
        priceCents: patch.priceCents,
        compareAtCents: patch.compareAtCents,
        status: patch.status,
      });
      if (patch.colours !== undefined) await admin.replaceColours(id, storedColours(patch.colours));
      return readBack(admin, id);
    });
  }

  /**
   * POST /admin/products/:id/stock: the conditional UPDATE, retried once after a deadlock or a serialization failure.
   * When it changes nothing, a second read tells an unknown product (404) from one whose stock would go below zero
   * (409 out_of_stock with the current stock). Not idempotent: each call adjusts again.
   */
  async adjustStock(id: number, { delta, note }: StockBody, { adminId, log }: StockAdjuster): Promise<StockResult> {
    const productId = String(id);
    const stock = await retryOnce(
      () => this.admin.adjustStock(id, delta),
      (error) => log.warn({ err: error, productId }, "stock adjustment aborted by Postgres; retrying once")
    );
    if (stock === undefined) {
      const current = await this.admin.stockOf(id);
      if (current === undefined) throw notFoundError();
      throw new AppError(409, "out_of_stock", "Stock can't go below zero.", { details: { stock: current } });
    }
    // There is no adjustments table: this line is the record of the change (api.md, database.md).
    log.info({ adminId, productId, delta, stock, note }, "stock adjusted");
    return { id: productId, stock };
  }

  /** GET /admin/stats: the admin overview's numbers. */
  async stats(): Promise<CatalogStats> {
    const { total, draft, active, archived, outOfStock } = await this.admin.productCounts();
    const { departments, featured } = await this.admin.departmentCounts();
    const lowStock = await this.admin.lowStock(LOW_STOCK_LIST_LIMIT);
    return {
      products: { total, draft, active, archived },
      departments,
      featuredDepartments: featured,
      outOfStock,
      lowStock: lowStock.map(({ id, name, stock }) => ({ id: String(id), name, stock })),
    };
  }
}
