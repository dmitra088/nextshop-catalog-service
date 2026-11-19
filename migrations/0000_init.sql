CREATE TABLE "categories" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "categories_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"department_id" integer NOT NULL,
	"parent_id" integer,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"position" integer NOT NULL,
	CONSTRAINT "categories_department_parent_slug_unique" UNIQUE NULLS NOT DISTINCT("department_id","parent_id","slug"),
	CONSTRAINT "categories_id_department_unique" UNIQUE("id","department_id"),
	CONSTRAINT "categories_not_own_parent" CHECK ("categories"."parent_id" <> "categories"."id"),
	CONSTRAINT "categories_slug_format" CHECK ("categories"."slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
	CONSTRAINT "categories_name_length" CHECK (char_length("categories"."name") BETWEEN 1 AND 60),
	CONSTRAINT "categories_position_not_negative" CHECK ("categories"."position" >= 0)
);
--> statement-breakpoint
CREATE TABLE "departments" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "departments_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"position" integer NOT NULL,
	"featured" boolean DEFAULT false NOT NULL,
	CONSTRAINT "departments_slug_unique" UNIQUE("slug"),
	CONSTRAINT "departments_slug_format" CHECK ("departments"."slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
	CONSTRAINT "departments_name_length" CHECK (char_length("departments"."name") BETWEEN 1 AND 60),
	CONSTRAINT "departments_position_not_negative" CHECK ("departments"."position" >= 0)
);
--> statement-breakpoint
CREATE TABLE "product_colours" (
	"product_id" integer NOT NULL,
	"position" smallint NOT NULL,
	"name" text NOT NULL,
	"hex" text NOT NULL,
	CONSTRAINT "product_colours_pkey" PRIMARY KEY("product_id","name"),
	CONSTRAINT "product_colours_product_position_unique" UNIQUE("product_id","position"),
	CONSTRAINT "product_colours_name_length" CHECK (char_length("product_colours"."name") BETWEEN 1 AND 40),
	CONSTRAINT "product_colours_hex_format" CHECK ("product_colours"."hex" ~ '^#[0-9a-f]{6}$'),
	CONSTRAINT "product_colours_position_not_negative" CHECK ("product_colours"."position" >= 0)
);
--> statement-breakpoint
CREATE TABLE "products" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "products_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"name" text NOT NULL,
	"brand" text NOT NULL,
	"price_cents" integer NOT NULL,
	"compare_at_cents" integer,
	"rating" numeric(2, 1) DEFAULT 0 NOT NULL,
	"review_count" integer DEFAULT 0 NOT NULL,
	"category_id" integer NOT NULL,
	"stock" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"image_url" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "products_name_length" CHECK (char_length("products"."name") BETWEEN 1 AND 200),
	CONSTRAINT "products_brand_length" CHECK (char_length("products"."brand") BETWEEN 1 AND 80),
	CONSTRAINT "products_price_range" CHECK ("products"."price_cents" BETWEEN 1 AND 1000000),
	CONSTRAINT "products_compare_at_above_price" CHECK ("products"."compare_at_cents" IS NULL OR "products"."compare_at_cents" > "products"."price_cents"),
	CONSTRAINT "products_rating_range" CHECK ("products"."rating" BETWEEN 0 AND 5),
	CONSTRAINT "products_review_count_not_negative" CHECK ("products"."review_count" >= 0),
	CONSTRAINT "products_stock_not_negative" CHECK ("products"."stock" >= 0),
	CONSTRAINT "products_status_check" CHECK ("products"."status" IN ('draft', 'active', 'archived'))
);
--> statement-breakpoint
CREATE TABLE "stock_reservation_items" (
	"order_id" uuid NOT NULL,
	"product_id" integer NOT NULL,
	"qty" integer NOT NULL,
	CONSTRAINT "stock_reservation_items_pkey" PRIMARY KEY("order_id","product_id"),
	CONSTRAINT "stock_reservation_items_qty_positive" CHECK ("stock_reservation_items"."qty" > 0)
);
--> statement-breakpoint
CREATE TABLE "stock_reservations" (
	"order_id" uuid PRIMARY KEY NOT NULL,
	"status" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"released_at" timestamp with time zone,
	CONSTRAINT "stock_reservations_status_check" CHECK ("stock_reservations"."status" IN ('reserved', 'released')),
	CONSTRAINT "stock_reservations_released_at_matches_status" CHECK (("stock_reservations"."released_at" IS NOT NULL) = ("stock_reservations"."status" = 'released'))
);
--> statement-breakpoint
ALTER TABLE "categories" ADD CONSTRAINT "categories_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "categories" ADD CONSTRAINT "categories_parent_same_department_fk" FOREIGN KEY ("parent_id","department_id") REFERENCES "public"."categories"("id","department_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_colours" ADD CONSTRAINT "product_colours_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_reservation_items" ADD CONSTRAINT "stock_reservation_items_order_id_stock_reservations_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."stock_reservations"("order_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_reservation_items" ADD CONSTRAINT "stock_reservation_items_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "products_category_idx" ON "products" USING btree ("category_id");--> statement-breakpoint
CREATE VIEW "public"."product_search" AS (SELECT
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
JOIN departments d ON d.id = c.department_id);