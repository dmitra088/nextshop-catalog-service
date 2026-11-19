// catalog_db, as docs/backend/database.md (nextshop-infra) defines it: the taxonomy, products, colours, stock
// reservations and the product_search view. Constraint and index names are part of the design: handlers match on them.
// After a change, `npm run db:generate -- --name=<change>` writes the migration; commit it with the schema.
import { relations, sql, type SQL } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  numeric,
  pgTable,
  pgView,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { PRODUCT_STATUSES, RESERVATION_STATUSES } from "./statuses.js";

/** `<column> IN ('a', 'b')` for a CHECK. The values are compile-time constants, never user input. */
export const inList = (column: AnyPgColumn, values: readonly string[]): SQL =>
  sql`${column} IN (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;

export const departments = pgTable(
  "departments",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    /** The order in web-kit's commerce/taxonomy.ts; read with ORDER BY position, id. */
    position: integer("position").notNull(),
    /** The six departments on the home page. */
    featured: boolean("featured").notNull().default(false),
  },
  (t) => [
    unique("departments_slug_unique").on(t.slug),
    check("departments_slug_format", sql`${t.slug} ~ '^[a-z0-9]+(-[a-z0-9]+)*$'`),
    check("departments_name_length", sql`char_length(${t.name}) BETWEEN 1 AND 60`),
    check("departments_position_not_negative", sql`${t.position} >= 0`),
  ]
);

/** A row without a parent is a category (level 2); a row with one is a subcategory (level 3). */
export const categories = pgTable(
  "categories",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    departmentId: integer("department_id")
      .notNull()
      .references(() => departments.id),
    parentId: integer("parent_id"),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    position: integer("position").notNull(),
  },
  (t) => [
    // NULLS NOT DISTINCT: every top-level category has a NULL parent, and plain UNIQUE wouldn't compare those.
    unique("categories_department_parent_slug_unique").on(t.departmentId, t.parentId, t.slug).nullsNotDistinct(),
    unique("categories_id_department_unique").on(t.id, t.departmentId),
    // A subcategory is always in its parent's department (product_search relies on it).
    foreignKey({
      name: "categories_parent_same_department_fk",
      columns: [t.parentId, t.departmentId],
      foreignColumns: [t.id, t.departmentId],
    }),
    check("categories_not_own_parent", sql`${t.parentId} <> ${t.id}`),
    check("categories_slug_format", sql`${t.slug} ~ '^[a-z0-9]+(-[a-z0-9]+)*$'`),
    check("categories_name_length", sql`char_length(${t.name}) BETWEEN 1 AND 60`),
    check("categories_position_not_negative", sql`${t.position} >= 0`),
  ]
);

export const products = pgTable(
  "products",
  {
    /** Seeded 1–72 (web-kit's catalog order); the first admin-created product gets 73. The API exposes strings. */
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    name: text("name").notNull(),
    brand: text("brand").notNull(),
    /** USD cents, 1 to 1,000,000. */
    priceCents: integer("price_cents").notNull(),
    /** The pre-sale price: NULL when the product isn't on sale. */
    compareAtCents: integer("compare_at_cents"),
    rating: numeric("rating", { precision: 2, scale: 1, mode: "number" }).notNull().default(0),
    reviewCount: integer("review_count").notNull().default(0),
    /** A leaf of the taxonomy: a subcategory, or a category without subcategories. */
    categoryId: integer("category_id")
      .notNull()
      .references(() => categories.id),
    /** Units on hand. Only reserve, release and the admin stock delta change it. */
    stock: integer("stock").notNull().default(0),
    status: text("status", { enum: PRODUCT_STATUSES }).notNull().default("draft"),
    /** NULL for now; the UI keeps its placeholders. */
    imageUrl: text("image_url"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => sql`now()`),
  },
  (t) => [
    index("products_category_idx").on(t.categoryId),
    check("products_name_length", sql`char_length(${t.name}) BETWEEN 1 AND 200`),
    check("products_brand_length", sql`char_length(${t.brand}) BETWEEN 1 AND 80`),
    check("products_price_range", sql`${t.priceCents} BETWEEN 1 AND 1000000`),
    check(
      "products_compare_at_above_price",
      sql`${t.compareAtCents} IS NULL OR ${t.compareAtCents} > ${t.priceCents}`
    ),
    check("products_rating_range", sql`${t.rating} BETWEEN 0 AND 5`),
    check("products_review_count_not_negative", sql`${t.reviewCount} >= 0`),
    check("products_stock_not_negative", sql`${t.stock} >= 0`),
    check("products_status_check", inList(t.status, PRODUCT_STATUSES)),
  ]
);

/** Colour names are unique per product: cart lines and order items refer to a colour by its name. */
export const productColours = pgTable(
  "product_colours",
  {
    productId: integer("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    /** Swatch order; position 0 is the product's first colour. */
    position: smallint("position").notNull(),
    name: text("name").notNull(),
    /** Lower-case #rrggbb. */
    hex: text("hex").notNull(),
  },
  (t) => [
    primaryKey({ name: "product_colours_pkey", columns: [t.productId, t.name] }),
    unique("product_colours_product_position_unique").on(t.productId, t.position),
    check("product_colours_name_length", sql`char_length(${t.name}) BETWEEN 1 AND 40`),
    check("product_colours_hex_format", sql`${t.hex} ~ '^#[0-9a-f]{6}$'`),
    check("product_colours_position_not_negative", sql`${t.position} >= 0`),
  ]
);

/**
 * One header per order. `order_id` is order-service's orders.id (no foreign key across databases). A `released` header
 * without items is a tombstone: a release arrived first, and a later reserve for that order is refused.
 */
export const stockReservations = pgTable(
  "stock_reservations",
  {
    orderId: uuid("order_id").primaryKey(),
    status: text("status", { enum: RESERVATION_STATUSES }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    releasedAt: timestamp("released_at", { withTimezone: true }),
  },
  (t) => [
    check("stock_reservations_status_check", inList(t.status, RESERVATION_STATUSES)),
    check(
      "stock_reservations_released_at_matches_status",
      sql`(${t.releasedAt} IS NOT NULL) = (${t.status} = 'released')`
    ),
  ]
);

/** One row per product, with the quantities summed across colours (stock is per product). */
export const stockReservationItems = pgTable(
  "stock_reservation_items",
  {
    orderId: uuid("order_id")
      .notNull()
      .references(() => stockReservations.orderId, { onDelete: "cascade" }),
    productId: integer("product_id")
      .notNull()
      .references(() => products.id),
    qty: integer("qty").notNull(),
  },
  (t) => [
    primaryKey({ name: "stock_reservation_items_pkey", columns: [t.orderId, t.productId] }),
    check("stock_reservation_items_qty_positive", sql`${t.qty} > 0`),
  ]
);

/**
 * Every product with its taxonomy path and search text (web-kit's searchText()), whatever its status: each query adds
 * its own status filter. A plain view, so a rename or a re-categorisation can't leave a stale copy behind.
 */
export const productSearch = pgView("product_search", {
  id: integer("id").notNull(),
  name: text("name").notNull(),
  brand: text("brand").notNull(),
  priceCents: integer("price_cents").notNull(),
  compareAtCents: integer("compare_at_cents"),
  rating: numeric("rating", { precision: 2, scale: 1, mode: "number" }).notNull(),
  reviewCount: integer("review_count").notNull(),
  stock: integer("stock").notNull(),
  status: text("status", { enum: PRODUCT_STATUSES }).notNull(),
  imageUrl: text("image_url"),
  categoryId: integer("category_id").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  departmentId: integer("department_id").notNull(),
  departmentSlug: text("department_slug").notNull(),
  departmentName: text("department_name").notNull(),
  categorySlug: text("category_slug").notNull(),
  categoryName: text("category_name").notNull(),
  /** NULL for a product on a category leaf. */
  subcategorySlug: text("subcategory_slug"),
  subcategoryName: text("subcategory_name"),
  /** "electronics/audio/headphones", or two segments for a product on a category leaf. */
  path: text("path").notNull(),
  searchText: text("search_text").notNull(),
}).as(sql`SELECT
  p.id, p.name, p.brand, p.price_cents, p.compare_at_cents, p.rating, p.review_count, p.stock, p.status,
  p.image_url, p.category_id, p.created_at, p.updated_at,
  d.id   AS department_id,
  d.slug AS department_slug,
  d.name AS department_name,
  coalesce(parent.slug, c.slug) AS category_slug,
  coalesce(parent.name, c.name) AS category_name,
  CASE WHEN c.parent_id IS NOT NULL THEN c.slug END AS subcategory_slug,
  CASE WHEN c.parent_id IS NOT NULL THEN c.name END AS subcategory_name,
  concat_ws('/', d.slug, coalesce(parent.slug, c.slug), CASE WHEN c.parent_id IS NOT NULL THEN c.slug END) AS path,
  lower(concat_ws(' ', p.name, p.brand, d.name, coalesce(parent.name, c.name),
    CASE WHEN c.parent_id IS NOT NULL THEN c.name END)) AS search_text
FROM products p
JOIN categories c ON c.id = p.category_id
LEFT JOIN categories parent ON parent.id = c.parent_id
JOIN departments d ON d.id = c.department_id`);

export const departmentsRelations = relations(departments, ({ many }) => ({ categories: many(categories) }));

export const categoriesRelations = relations(categories, ({ one, many }) => ({
  department: one(departments, { fields: [categories.departmentId], references: [departments.id] }),
  parent: one(categories, { fields: [categories.parentId], references: [categories.id], relationName: "parent" }),
  subcategories: many(categories, { relationName: "parent" }),
  products: many(products),
}));

export const productsRelations = relations(products, ({ one, many }) => ({
  category: one(categories, { fields: [products.categoryId], references: [categories.id] }),
  colours: many(productColours),
}));

export const productColoursRelations = relations(productColours, ({ one }) => ({
  product: one(products, { fields: [productColours.productId], references: [products.id] }),
}));

export const stockReservationsRelations = relations(stockReservations, ({ many }) => ({
  items: many(stockReservationItems),
}));

export const stockReservationItemsRelations = relations(stockReservationItems, ({ one }) => ({
  reservation: one(stockReservations, {
    fields: [stockReservationItems.orderId],
    references: [stockReservations.orderId],
  }),
  product: one(products, { fields: [stockReservationItems.productId], references: [products.id] }),
}));

export type Department = typeof departments.$inferSelect;
export type CategoryRow = typeof categories.$inferSelect;
export type Product = typeof products.$inferSelect;
export type NewProduct = typeof products.$inferInsert;
export type ProductColour = typeof productColours.$inferSelect;
export type StockReservation = typeof stockReservations.$inferSelect;
export type StockReservationItem = typeof stockReservationItems.$inferSelect;
export type ProductSearchRow = typeof productSearch.$inferSelect;
