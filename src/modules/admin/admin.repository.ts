import { and, asc, count, eq, isNull, lte, notExists, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Executor } from "../../db/client.js";
import {
  categories,
  departments,
  productColours,
  products,
  productSearch,
  type ProductSearchRow,
} from "../../db/schema.js";
import { LOW_STOCK_THRESHOLD, type ProductStatus } from "../../db/statuses.js";
import { coloursOf, PRODUCT_COLUMNS } from "../products/products.repository.js";
import type { Colour } from "../products/products.schema.js";

/** An AdminProduct's columns: a public Product's, in any status, plus the timestamps. */
const ADMIN_PRODUCT_COLUMNS = {
  ...PRODUCT_COLUMNS,
  createdAt: productSearch.createdAt,
  updatedAt: productSearch.updatedAt,
};

export type AdminProductRow = Pick<ProductSearchRow, keyof typeof ADMIN_PRODUCT_COLUMNS>;

/** The categories row a submitted path names, and whether it is a leaf, the only kind products may sit on. */
export type PathTarget = { id: number; isLeaf: boolean };

/** What admin create and patch write to products. stock, rating, review_count and image_url are never among them. */
export type ProductValues = {
  name: string;
  brand: string;
  categoryId: number;
  priceCents: number;
  compareAtCents: number | null;
  status: ProductStatus;
};

/** The price columns PATCH merges its changes with. */
export type PriceRow = { priceCents: number; compareAtCents: number | null };

export type ProductCounts = { total: number; draft: number; active: number; archived: number; outOfStock: number };

export type DepartmentCounts = { departments: number; featured: number };

export type LowStockRow = { id: number; name: string; stock: number };

/** Rows that meet `condition`, as a number (count is a bigint, which pg hands over as a string). */
const countWhere = (condition: SQL | undefined) => sql<number>`count(*) FILTER (WHERE ${condition})`.mapWith(Number);

const withStatus = (status: ProductStatus | undefined): SQL | undefined =>
  status === undefined ? undefined : eq(productSearch.status, status);

/**
 * Data access for the admin routes. Only this layer talks to Drizzle. It runs on the pool or, inside `transaction()`,
 * on one transaction, so a write and the answer read back from it see the same rows.
 */
export class AdminRepository {
  constructor(private readonly db: Executor) {}

  /** Runs `work` in one transaction, handing it a repository bound to that transaction. */
  transaction<T>(work: (repository: AdminRepository) => Promise<T>): Promise<T> {
    return this.db.transaction((tx) => work(new AdminRepository(tx)));
  }

  /** How many products the list has: all of them, or those with `status`. Run first, so the page can be clamped. */
  async count(status: ProductStatus | undefined): Promise<number> {
    const [row] = await this.db.select({ total: count() }).from(productSearch).where(withStatus(status));
    return row?.total ?? 0;
  }

  /** One page of the admin list, by id: drafts included. */
  page(
    status: ProductStatus | undefined,
    { offset, limit }: { offset: number; limit: number }
  ): Promise<AdminProductRow[]> {
    return this.db
      .select(ADMIN_PRODUCT_COLUMNS)
      .from(productSearch)
      .where(withStatus(status))
      .orderBy(asc(productSearch.id))
      .limit(limit)
      .offset(offset);
  }

  /** One product in any status. */
  async byId(id: number): Promise<AdminProductRow | undefined> {
    const [row] = await this.db.select(ADMIN_PRODUCT_COLUMNS).from(productSearch).where(eq(productSearch.id, id));
    return row;
  }

  coloursOf(ids: readonly number[]): Promise<Map<number, Colour[]>> {
    return coloursOf(this.db, ids);
  }

  /**
   * The node `path` names: [department, category] is a top-level category, [department, category, subcategory] a
   * subcategory of it, each found by its slugs (categories_department_parent_slug_unique makes it one row at most).
   * It is a leaf when no row names it as its parent. Undefined when the path names nothing.
   */
  async pathTarget(path: readonly string[]): Promise<PathTarget | undefined> {
    const [departmentSlug, categorySlug, subcategorySlug] = path;
    if (departmentSlug === undefined || categorySlug === undefined) return undefined;
    const parent = alias(categories, "parent");
    const child = alias(categories, "child");
    // A subcategory's parent is always in its department (categories_parent_same_department_fk), so checking the
    // department of the row itself covers both levels.
    const node =
      subcategorySlug === undefined
        ? and(isNull(categories.parentId), eq(categories.slug, categorySlug))
        : and(isNull(parent.parentId), eq(parent.slug, categorySlug), eq(categories.slug, subcategorySlug));
    const children = this.db.select({ id: child.id }).from(child).where(eq(child.parentId, categories.id));
    const [row] = await this.db
      .select({ id: categories.id, isLeaf: sql<boolean>`${notExists(children)}` })
      .from(categories)
      .innerJoin(departments, eq(departments.id, categories.departmentId))
      .leftJoin(parent, eq(parent.id, categories.parentId))
      .where(and(eq(departments.slug, departmentSlug), node));
    return row;
  }

  /** A new product. stock, rating, review_count and image_url take their defaults (0, 0, 0, NULL). */
  async insertProduct(values: ProductValues): Promise<number> {
    const [row] = await this.db.insert(products).values(values).returning({ id: products.id });
    if (row === undefined) throw new Error("INSERT INTO products … RETURNING id returned no row");
    return row.id;
  }

  /** `colours` as the product's swatches, position = index. */
  async insertColours(productId: number, colours: readonly Colour[]): Promise<void> {
    if (colours.length === 0) return;
    await this.db
      .insert(productColours)
      .values(colours.map(({ name, hex }, position) => ({ productId, position, name, hex })));
  }

  /** Locks the product's row for the rest of the transaction and reads its prices; undefined when it doesn't exist. */
  async lockForUpdate(id: number): Promise<PriceRow | undefined> {
    const [row] = await this.db
      .select({ priceCents: products.priceCents, compareAtCents: products.compareAtCents })
      .from(products)
      .where(eq(products.id, id))
      .for("update");
    return row;
  }

  /** Writes the fields in `changes` (none, when only the colours change) and sets updated_at to now. */
  async updateProduct(id: number, changes: Partial<ProductValues>): Promise<void> {
    await this.db
      .update(products)
      .set({ ...changes, updatedAt: sql`now()` })
      .where(eq(products.id, id));
  }

  /** Replaces the product's colours as a whole: the old rows go, and the new ones take positions 0 to n-1. */
  async replaceColours(productId: number, colours: readonly Colour[]): Promise<void> {
    await this.db.delete(productColours).where(eq(productColours.productId, productId));
    await this.insertColours(productId, colours);
  }

  /**
   * database.md's admin stock delta: one conditional UPDATE, so it can never overwrite units a reservation took in the
   * meantime, and stock can't go below zero. The new stock, or undefined when no row qualified: no such product, or
   * the result would be negative.
   */
  async adjustStock(id: number, delta: number): Promise<number | undefined> {
    const [row] = await this.db
      .update(products)
      .set({ stock: sql`${products.stock} + ${delta}`, updatedAt: sql`now()` })
      .where(and(eq(products.id, id), sql`${products.stock} + ${delta} >= 0`))
      .returning({ stock: products.stock });
    return row?.stock;
  }

  /** The product's stock, or undefined when it doesn't exist. */
  async stockOf(id: number): Promise<number | undefined> {
    const [row] = await this.db.select({ stock: products.stock }).from(products).where(eq(products.id, id));
    return row?.stock;
  }

  /** Products per status, and the active ones without stock. */
  async productCounts(): Promise<ProductCounts> {
    const [row] = await this.db
      .select({
        total: count(),
        draft: countWhere(eq(products.status, "draft")),
        active: countWhere(eq(products.status, "active")),
        archived: countWhere(eq(products.status, "archived")),
        outOfStock: countWhere(and(eq(products.status, "active"), eq(products.stock, 0))),
      })
      .from(products);
    // An aggregate without GROUP BY always answers one row.
    if (row === undefined) throw new Error("count(*) over products returned no row");
    return row;
  }

  /** Departments, and those featured on the home page. */
  async departmentCounts(): Promise<DepartmentCounts> {
    const [row] = await this.db
      .select({ departments: count(), featured: countWhere(eq(departments.featured, true)) })
      .from(departments);
    if (row === undefined) throw new Error("count(*) over departments returned no row");
    return row;
  }

  /** Active products with LOW_STOCK_THRESHOLD units or fewer, the emptiest first, then by id. */
  lowStock(limit: number): Promise<LowStockRow[]> {
    return this.db
      .select({ id: products.id, name: products.name, stock: products.stock })
      .from(products)
      .where(and(eq(products.status, "active"), lte(products.stock, LOW_STOCK_THRESHOLD)))
      .orderBy(asc(products.stock), asc(products.id))
      .limit(limit);
  }
}
