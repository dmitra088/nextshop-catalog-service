import * as z from "zod";

// Request shapes for the products module. They follow web-kit's catalog-query, which keeps facets in the URL.

export const SORTS = ["relevance", "price-asc", "price-desc", "rating", "newest"] as const;
export const PAGE_SIZE = 12;

/** `?types=a&types=b` and `?types=a,b` both become ["a", "b"]. */
const slugList = z.preprocess(
  (value) => (value === undefined ? [] : (Array.isArray(value) ? value : [value]).flatMap((item) => String(item).split(","))),
  z.array(z.string().trim().regex(/^[a-z0-9-]{1,50}$/, "must be a lower-case slug")).max(20)
);

/** GET /api/catalog/products */
export const listProductsQuery = z.object({
  q: z.string().trim().max(100).default(""),
  /** Department / category / subcategory scope, e.g. "electronics/audio". */
  path: z
    .string()
    .regex(/^[a-z0-9-]+(\/[a-z0-9-]+){0,2}$/, "must look like department/category")
    .optional(),
  types: slugList,
  min: z.coerce.number().positive().optional(),
  max: z.coerce.number().positive().optional(),
  rating: z.coerce.number().min(1).max(5).optional(),
  deals: z.stringbool().default(false),
  sort: z.enum(SORTS).default("relevance"),
  page: z.coerce.number().int().min(1).max(1000).default(1),
});

export type ListProductsQuery = z.output<typeof listProductsQuery>;
