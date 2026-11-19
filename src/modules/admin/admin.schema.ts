import { pageQuery } from "@dmitra088/nextshop-service-kit";
import * as z from "zod";
import { LOW_STOCK_THRESHOLD, PRODUCT_STATUSES } from "../../db/statuses.js";
import { PRODUCT_ID_PATTERN, productSchema } from "../products/products.schema.js";

// The admin routes' request schemas, exactly as api.md's "Admin products and stats" writes them, and the shapes they
// answer with. Path ids reuse the products module's productIdParams. The rules zod can't check (a path that names a
// leaf, compareAtCents above the price, colour names unique ignoring case) are the service's.

/** GET /admin/products: up to 200 a page (the admin table loads everything at once), optionally one status. */
export const adminProductsQuery = z.strictObject({
  ...pageQuery(200),
  status: z.enum(PRODUCT_STATUSES).optional(),
});

export type AdminProductsQuery = z.output<typeof adminProductsQuery>;

const colourInput = z.strictObject({
  name: z.string().trim().min(1).max(40),
  /** Stored lower-case. */
  hex: z.string().regex(/^#[0-9a-fA-F]{6}$/),
});

export type ColourInput = z.output<typeof colourInput>;

/** The fields create and patch share. stock, rating, reviewCount, imageUrl and id aren't among them. */
const productFields = {
  name: z.string().trim().min(1).max(120),
  brand: z.string().trim().min(1).max(60),
  /** Must name a leaf category. */
  path: z
    .array(z.string().regex(/^[a-z0-9-]{1,50}$/))
    .min(2)
    .max(3),
  /** products_price_range: 1 to 1,000,000. */
  priceCents: z.number().int().min(1).max(1_000_000),
  compareAtCents: z.number().int().min(1).max(2_000_000).nullable(),
  status: z.enum(PRODUCT_STATUSES),
  /** Display order = array order. */
  colours: z.array(colourInput).max(12),
};

/** POST /admin/products. A new product is a draft without colours or a compare-at price unless the body says so. */
export const createProductBody = z.strictObject({
  ...productFields,
  compareAtCents: productFields.compareAtCents.default(null),
  status: productFields.status.default("draft"),
  colours: productFields.colours.default([]),
});

export type CreateProductBody = z.output<typeof createProductBody>;

/** PATCH /admin/products/:id: any of the fields, at least one. The strict schema is what refuses `stock`. */
export const patchProductBody = z
  .strictObject(productFields)
  .partial()
  .refine((body) => Object.keys(body).length > 0, { message: "Send at least one field." });

export type PatchProductBody = z.output<typeof patchProductBody>;

/** POST /admin/products/:id/stock: the only way an admin changes stock, as a change rather than a new value. */
export const stockBody = z.strictObject({
  delta: z
    .number()
    .int()
    .min(-10_000)
    .max(10_000)
    .refine((n) => n !== 0, { message: "Must not be 0." }),
  note: z.string().trim().max(200).optional(),
});

export type StockBody = z.output<typeof stockBody>;

// --- Responses ----------------------------------------------------------------------------------------------------

const productId = z.string().regex(PRODUCT_ID_PATTERN);

/** api.md "Times": ISO 8601 in UTC with milliseconds, "2026-10-17T09:30:00.000Z". */
const timestamp = z.iso.datetime({ precision: 3 });

/** api.md's AdminProduct: the shared Product with any status, drafts included, and its timestamps. */
export const adminProductSchema = productSchema.extend({
  status: z.enum(PRODUCT_STATUSES),
  createdAt: timestamp,
  /** Now after every PATCH and every stock change. */
  updatedAt: timestamp,
});

export type AdminProduct = z.output<typeof adminProductSchema>;

/** `Page<AdminProduct>`, by id. */
export const adminProductPageSchema = z.object({
  items: z.array(adminProductSchema),
  total: z.number().int().min(0),
  page: z.number().int().min(1),
  pageCount: z.number().int().min(1),
});

export type AdminProductPage = z.output<typeof adminProductPageSchema>;

/** The stock after an adjustment. */
export const stockResultSchema = z.object({ id: productId, stock: z.number().int().min(0) });

export type StockResult = z.output<typeof stockResultSchema>;

const count = z.number().int().min(0);

/** How many low-stock products the stats list at most. */
export const LOW_STOCK_LIST_LIMIT = 20;

/** api.md's CatalogStats, for the admin overview. */
export const catalogStatsSchema = z.object({
  products: z.object({ total: count, draft: count, active: count, archived: count }),
  /** Rows in departments. */
  departments: count,
  /** Departments on the home page (featured). */
  featuredDepartments: count,
  /** Active products with stock 0. */
  outOfStock: count,
  /** Active products with LOW_STOCK_THRESHOLD units or fewer: stock ascending, then id. */
  lowStock: z
    .array(z.object({ id: productId, name: z.string(), stock: count.max(LOW_STOCK_THRESHOLD) }))
    .max(LOW_STOCK_LIST_LIMIT),
});

export type CatalogStats = z.output<typeof catalogStatsSchema>;
