import { AppError } from "@dmitra088/nextshop-service-kit";
import type { ProductSearchRow } from "../../db/schema.js";
import type { ProductsRepository } from "./products.repository.js";
import type { ListProductsQuery } from "./products.schema.js";

export const NOT_IMPLEMENTED_MESSAGE = "Arrives in Phase 2; the zones use web-kit mock data until then.";

export type ProductPage = { items: ProductSearchRow[]; total: number; page: number; pageCount: number };

/** Business rules for products. Talks to the repository, never to Express. */
export class ProductsService {
  constructor(private readonly products: ProductsRepository) {}

  /** Phase 2: `const items = await this.products.list(query)`, plus a count for pageCount. */
  list(_query: ListProductsQuery): Promise<ProductPage> {
    return Promise.reject(new AppError(501, "not_implemented", NOT_IMPLEMENTED_MESSAGE));
  }
}
