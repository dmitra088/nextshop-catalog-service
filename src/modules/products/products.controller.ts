import type { RequestHandler } from "express";
import type { ListProductsQuery } from "./products.schema.js";
import type { ProductsService } from "./products.service.js";

/** HTTP in, HTTP out: reads the validated request, calls the service, shapes the response. */
export class ProductsController {
  constructor(private readonly products: ProductsService) {}

  /** GET /api/catalog/products (query already parsed by `validate`). */
  list: RequestHandler = async (req, res) => {
    const page = await this.products.list(req.query as unknown as ListProductsQuery);
    res.json(page);
  };
}
