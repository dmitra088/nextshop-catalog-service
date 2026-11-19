import type { RequestHandler } from "express";
import { sendPublicRead } from "../../http/cache.js";
import type { BatchQuery, ListProductsQuery, ProductIdParams } from "./products.schema.js";
import type { ProductsService } from "./products.service.js";

/**
 * HTTP in, HTTP out: reads the request its route's checks already parsed, calls the service, sends the answer. Every
 * 200 here is a public read; an error thrown on the way keeps the app-wide private, no-store.
 */
export class ProductsController {
  constructor(private readonly products: ProductsService) {}

  /** GET /api/catalog/products */
  list: RequestHandler = async (req, res) => {
    sendPublicRead(res, await this.products.list(req.query as unknown as ListProductsQuery));
  };

  /** GET /api/catalog/products/batch?ids=15,999,1 */
  batch: RequestHandler = async (req, res) => {
    const { ids } = req.query as unknown as BatchQuery;
    sendPublicRead(res, await this.products.batch(ids.split(",").map(Number)));
  };

  /** GET /api/catalog/products/:id, the id already checked against the product id pattern. */
  detail: RequestHandler = async (req, res) => {
    const { id } = req.params as ProductIdParams;
    sendPublicRead(res, await this.products.detail(Number(id)));
  };
}
