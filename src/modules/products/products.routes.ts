import type { Router } from "express";
import type { Database } from "../../db/client.js";
import { PUBLIC_READ } from "../../http/cache.js";
import { dbBusy, errorResponse, unexpectedQuery, validationFailed } from "../../http/responses.js";
import { buildRouter, type RouteTable } from "../../http/routes.js";
import { ProductsController } from "./products.controller.js";
import { ProductsRepository } from "./products.repository.js";
import {
  batchQuery,
  batchSchema,
  listProductsQuery,
  productIdParams,
  productListSchema,
  productSchema,
} from "./products.schema.js";
import { ProductsService } from "./products.service.js";

/**
 * The public product reads. Express 5 has no inline regex in paths, so `/products/:id` would also match "batch":
 * buildRouter registers routes in key order, and `batch` comes before `detail`.
 */
export const productsRoutes = {
  prefix: "/api/catalog",
  routes: {
    list: {
      method: "get",
      path: "/products",
      summary:
        "Active products, filtered, sorted and paged, with the Type facet's counts. Behind /products, " +
        "/category/..., /search and the home page rails.",
      guard: "public",
      query: listProductsQuery,
      responses: {
        200: {
          description: `One page; a page past the end answers the last one. Cache-Control: ${PUBLIC_READ}.`,
          schema: productListSchema,
        },
        400: validationFailed,
        503: dbBusy,
      },
    },
    batch: {
      method: "get",
      path: "/products/batch",
      summary: "Several products by id: active and archived ones in order of first appearance, each once.",
      guard: "public",
      query: batchQuery,
      responses: {
        200: {
          description:
            "Archived products are flagged by status; unknown ids and drafts are listed in missing. " +
            `Cache-Control: ${PUBLIC_READ}.`,
          schema: batchSchema,
        },
        400: validationFailed,
        503: dbBusy,
      },
    },
    detail: {
      method: "get",
      path: "/products/:id",
      summary: "One product, for the product page. Active and archived products come back with their status.",
      guard: "public",
      params: productIdParams,
      responses: {
        200: { description: `The product. Cache-Control: ${PUBLIC_READ}.`, schema: productSchema },
        400: unexpectedQuery,
        404: errorResponse("An unknown, draft or malformed id.", ["not_found"]),
        503: dbBusy,
      },
    },
  },
} as const satisfies RouteTable;

/** Mounted at productsRoutes.prefix. */
export function productsRouter(db: Database): Router {
  const controller = new ProductsController(new ProductsService(new ProductsRepository(db)));
  return buildRouter(productsRoutes, { list: controller.list, batch: controller.batch, detail: controller.detail });
}
