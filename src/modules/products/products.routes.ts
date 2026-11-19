import type { Router } from "express";
import type { Database } from "../../db/client.js";
import { errorResponse, validationFailed } from "../../http/responses.js";
import { buildRouter, type RouteTable } from "../../http/routes.js";
import { ProductsController } from "./products.controller.js";
import { ProductsRepository } from "./products.repository.js";
import { listProductsQuery } from "./products.schema.js";
import { ProductsService } from "./products.service.js";

/** Browsing is public. The skeleton's list route stays until the catalog reads replace this module. */
export const productsRoutes = {
  prefix: "/api/catalog",
  routes: {
    list: {
      method: "get",
      path: "/products",
      summary: "The product list (skeleton: validates its query, then answers 501).",
      guard: "public",
      query: listProductsQuery,
      responses: {
        400: validationFailed,
        501: errorResponse("Not implemented yet: the zones use web-kit's mock catalog.", ["not_implemented"]),
      },
    },
  },
} as const satisfies RouteTable;

/** Mounted at productsRoutes.prefix. */
export function productsRouter(db: Database): Router {
  const controller = new ProductsController(new ProductsService(new ProductsRepository(db)));
  return buildRouter(productsRoutes, { list: controller.list });
}
