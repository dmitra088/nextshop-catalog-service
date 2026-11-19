import { expect } from "vitest";
import type { AdminProduct } from "../../src/modules/admin/admin.schema.js";
import type { Catalog } from "./catalog.js";

// Helpers for the admin routes' tests (admin-products, admin-stock).

/** The admin router's prefix. */
export const ADMIN = "/api/catalog/admin";

/** Reads a product through the admin API, which shows every status, as the admin. */
export async function adminProduct(catalog: Catalog, id: string): Promise<AdminProduct> {
  const { status, body } = await catalog.send<AdminProduct>("GET", `${ADMIN}/products/${id}`, { as: "admin" });
  expect(status, `GET ${ADMIN}/products/${id}`).toBe(200);
  return body;
}

/** The product's timestamps as Postgres holds them, in the API's format. */
export async function timestampsOf(catalog: Catalog, id: number): Promise<{ createdAt: string; updatedAt: string }> {
  const { rows } = await catalog.database.pool.query<{ created_at: Date; updated_at: Date }>(
    "SELECT created_at, updated_at FROM products WHERE id = $1",
    [id]
  );
  const [row] = rows;
  if (!row) throw new Error(`no product ${id}`);
  return { createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString() };
}

/** Moves a product's timestamps an hour back, so a write's new updatedAt is certainly later (no fake clocks). */
export async function ageProduct(catalog: Catalog, id: number): Promise<void> {
  await catalog.database.pool.query(
    "UPDATE products SET created_at = created_at - interval '1 hour', updated_at = updated_at - interval '1 hour' " +
      "WHERE id = $1",
    [id]
  );
}
