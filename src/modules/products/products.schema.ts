import { pageQuery } from "@dmitra088/nextshop-service-kit";
import * as z from "zod";
import type { ProductStatus } from "../../db/statuses.js";

// The products module's request schemas (api.md "GET /api/catalog/products", "batch" and "products/:id") and the
// response shapes its routes document. Admin routes reuse productIdParams and productSchema.

/** api.md "Ids": product ids are integers sent as strings, "1" to "999999999". */
export const PRODUCT_ID_PATTERN = /^[1-9]\d{0,8}$/;

const productId = z.string().regex(PRODUCT_ID_PATTERN);

export const SORTS = ["relevance", "price-asc", "price-desc", "rating", "newest", "reviews"] as const;
export type Sort = (typeof SORTS)[number];

/** GET /api/catalog/products, as api.md writes it. min and max are cents; type repeats (type=a&type=b). */
export const listProductsQuery = z.strictObject({
  q: z.string().trim().max(100).default(""),
  path: z
    .string()
    .regex(/^[a-z0-9-]{1,50}(\/[a-z0-9-]{1,50}){0,2}$/)
    .optional(),
  type: z.preprocess(
    (value) => (value === undefined ? [] : [value].flat()),
    z.array(z.string().min(1).max(50)).max(20)
  ),
  min: z.coerce.number().int().min(1).optional(),
  max: z.coerce.number().int().min(1).optional(),
  rating: z.coerce.number().positive().optional(),
  deals: z.enum(["0", "1"]).optional(),
  sort: z.enum(SORTS).default("relevance"),
  ...pageQuery(48),
});

export type ListProductsQuery = z.output<typeof listProductsQuery>;

/** GET /api/catalog/products/batch: 1 to 100 comma-separated ids, repeats allowed. */
export const batchQuery = z.strictObject({
  ids: z.string().regex(/^[1-9]\d{0,8}(,[1-9]\d{0,8}){0,99}$/),
});

export type BatchQuery = z.output<typeof batchQuery>;

/** `/products/:id`. buildRouter answers an id that doesn't match with 404 before any query runs. */
export const productIdParams = z.strictObject({ id: productId });

export type ProductIdParams = z.output<typeof productIdParams>;

// --- Responses ----------------------------------------------------------------------------------------------------

const colourSchema = z.object({ name: z.string(), hex: z.string().regex(/^#[0-9a-f]{6}$/) });

/** Statuses a public read can return: drafts are visible to admins only. */
export const PUBLIC_STATUSES = ["active", "archived"] as const satisfies readonly ProductStatus[];

export type PublicStatus = (typeof PUBLIC_STATUSES)[number];

/** api.md's shared `Product` type. */
export const productSchema = z.object({
  id: productId,
  name: z.string(),
  brand: z.string(),
  /** products_price_range: 1 to 1,000,000 cents. */
  priceCents: z.number().int().min(1).max(1_000_000),
  /** The pre-sale price; null when not on sale, otherwise above priceCents. */
  compareAtCents: z.number().int().min(1).nullable(),
  currency: z.literal("USD"),
  rating: z.number().min(0).max(5),
  reviewCount: z.number().int().min(0),
  /** Slugs: [department, category] or [department, category, subcategory]. */
  path: z.array(z.string()).min(2).max(3),
  /** Display order; [] when the product has none. */
  colours: z.array(colourSchema),
  /** Always null for now (placeholder images). */
  imageUrl: z.string().nullable(),
  status: z.enum(PUBLIC_STATUSES),
  /** Units that can be bought now: reservations are already deducted. */
  stock: z.number().int().min(0),
});

export type Product = z.output<typeof productSchema>;
export type Colour = Product["colours"][number];

/** `Page<Product>` plus the Type facet: subcategory slug -> count over the base set, non-zero entries only. */
export const productListSchema = z.object({
  items: z.array(productSchema),
  total: z.number().int().min(0),
  page: z.number().int().min(1),
  pageCount: z.number().int().min(1),
  facets: z.object({ types: z.record(z.string(), z.number().int().min(1)) }),
});

export type ProductList = z.output<typeof productListSchema>;

/** Active and archived products in the order asked; unknown ids and drafts in `missing`. */
export const batchSchema = z.object({ items: z.array(productSchema), missing: z.array(productId) });

export type Batch = z.output<typeof batchSchema>;
