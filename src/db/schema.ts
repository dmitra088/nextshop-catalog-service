// Draft tables for Phase 2. They mirror web-kit's mock catalog (commerce/catalog), so the zones can switch from mock
// data to this service without changing shape. Generate migrations with `npm run db:generate` once the design settles.
import { sql } from "drizzle-orm";
import { check, index, integer, jsonb, numeric, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export type Colour = { name: string; hex: string };

export const products = pgTable(
  "products",
  {
    /** The mock catalog's ids ("1" … "72") stay valid, so /products/1 keeps meaning the same thing. */
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    brand: text("brand").notNull(),
    /** USD, in cents. */
    priceCents: integer("price_cents").notNull(),
    /** Original price while on sale; null when not on sale. */
    compareAtCents: integer("compare_at_cents"),
    rating: numeric("rating", { precision: 2, scale: 1, mode: "number" }).notNull().default(0),
    reviewCount: integer("review_count").notNull().default(0),
    /** Taxonomy slugs: [department, category, subcategory?]. */
    path: text("path").array().notNull(),
    colours: jsonb("colours").$type<Colour[]>().notNull().default([]),
    stock: integer("stock").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("products_path_idx").using("gin", table.path),
    index("products_price_idx").on(table.priceCents),
    check("products_price_not_negative", sql`${table.priceCents} >= 0`),
    check(
      "products_compare_at_above_price",
      sql`${table.compareAtCents} IS NULL OR ${table.compareAtCents} > ${table.priceCents}`
    ),
    check("products_rating_range", sql`${table.rating} BETWEEN 0 AND 5`),
  ]
);

export type Product = typeof products.$inferSelect;
export type NewProduct = typeof products.$inferInsert;
