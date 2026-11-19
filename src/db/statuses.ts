// Value lists shared by the schema's CHECK constraints, the zod request schemas and the code (database.md).
// Statuses are text columns with a CHECK, never pgEnum.

export const PRODUCT_STATUSES = ["draft", "active", "archived"] as const;
export const RESERVATION_STATUSES = ["reserved", "released"] as const;

/** Active products with this many units or fewer count as low stock (cart availability, admin stats). */
export const LOW_STOCK_THRESHOLD = 5;

export type ProductStatus = (typeof PRODUCT_STATUSES)[number];
export type ReservationStatus = (typeof RESERVATION_STATUSES)[number];
