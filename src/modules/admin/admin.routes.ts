import { requireAdmin } from "@dmitra088/nextshop-service-kit";
import express, { type Router } from "express";
import type { Database } from "../../db/client.js";
import { LOW_STOCK_THRESHOLD } from "../../db/statuses.js";
import {
  constraintViolation,
  errorResponse,
  invalidBody,
  notFound,
  payloadTooLarge,
  unauthorized,
  unexpectedQuery,
  unsupportedMediaType,
  validationFailed,
} from "../../http/responses.js";
import { buildRouter, type RouteTable } from "../../http/routes.js";
import { productIdParams } from "../products/products.schema.js";
import { AdminController } from "./admin.controller.js";
import { AdminRepository } from "./admin.repository.js";
import {
  adminProductPageSchema,
  adminProductSchema,
  adminProductsQuery,
  catalogStatsSchema,
  createProductBody,
  LOW_STOCK_LIST_LIMIT,
  patchProductBody,
  stockBody,
  stockResultSchema,
} from "./admin.schema.js";
import { AdminService } from "./admin.service.js";

// What requireAdmin answers on every admin route, and what the app-wide guards add on writes.
const forbidden = errorResponse("Signed in, but without an admin role.", ["forbidden"]);
const forbiddenWrite = errorResponse(
  "forbidden: signed in, but without an admin role. bad_origin: a write that doesn't come from the site's origin.",
  ["forbidden", "bad_origin"]
);
const unavailable = errorResponse(
  "auth_unavailable: auth-service timed out or answered 429 or 5xx. db_busy: a deadlock, a lock or a statement " +
    "timeout. Sent with Retry-After: 5.",
  ["auth_unavailable", "db_busy"]
);

/**
 * Product and stock management and the overview's numbers, for admins only (api.md "Admin products and stats").
 * Drafts are visible here and nowhere else. Every answer is private, no-store.
 */
export const adminRoutes = {
  prefix: "/api/catalog/admin",
  routes: {
    list: {
      method: "get",
      path: "/products",
      summary: "Every product in any status, by id. The admin products table loads them all with pageSize=200.",
      guard: "admin",
      query: adminProductsQuery,
      responses: {
        200: { description: "One page; a page past the end answers the last one.", schema: adminProductPageSchema },
        400: validationFailed,
        401: unauthorized,
        403: forbidden,
        503: unavailable,
      },
    },
    create: {
      method: "post",
      path: "/products",
      summary:
        "Creates a product and its colours. It starts with stock, rating and reviewCount at 0 and as a draft unless " +
        "the body says otherwise; stock then changes only through POST /products/{id}/stock. Not idempotent.",
      guard: "admin",
      body: createProductBody,
      responses: {
        201: { description: "The new product. Its id comes after the seeded 72.", schema: adminProductSchema },
        400: invalidBody,
        401: unauthorized,
        403: forbiddenWrite,
        413: payloadTooLarge,
        415: unsupportedMediaType,
        422: constraintViolation,
        503: unavailable,
      },
    },
    detail: {
      method: "get",
      path: "/products/:id",
      summary: "One product in any status, drafts included, for the product form's edit page.",
      guard: "admin",
      params: productIdParams,
      responses: {
        200: { description: "The product.", schema: adminProductSchema },
        400: unexpectedQuery,
        401: unauthorized,
        403: forbidden,
        404: notFound,
        503: unavailable,
      },
    },
    update: {
      method: "patch",
      path: "/products/:id",
      summary:
        "Changes only the fields sent; colours replaces the whole list and updatedAt becomes now. Never stock: a " +
        "body with stock is a 400. The last write wins.",
      guard: "admin",
      params: productIdParams,
      body: patchProductBody,
      responses: {
        200: { description: "The product as it now is.", schema: adminProductSchema },
        400: invalidBody,
        401: unauthorized,
        403: forbiddenWrite,
        404: notFound,
        413: payloadTooLarge,
        415: unsupportedMediaType,
        422: constraintViolation,
        503: unavailable,
      },
    },
    stock: {
      method: "post",
      path: "/products/:id/stock",
      summary:
        "Adds delta (negative to take units away) to the product's stock in one conditional UPDATE, so it never " +
        "overwrites units reservations took and never goes below zero. Not idempotent.",
      guard: "admin",
      params: productIdParams,
      body: stockBody,
      responses: {
        200: { description: "The stock after the change.", schema: stockResultSchema },
        400: invalidBody,
        401: unauthorized,
        403: forbiddenWrite,
        404: notFound,
        409: errorResponse("The change would take stock below zero; stock is the current value.", ["out_of_stock"], {
          stock: stockResultSchema.shape.stock,
        }),
        413: payloadTooLarge,
        415: unsupportedMediaType,
        503: unavailable,
      },
    },
    stats: {
      method: "get",
      path: "/stats",
      summary: "The admin overview's numbers: products per status, departments, and stock alerts.",
      guard: "admin",
      responses: {
        200: {
          description:
            `lowStock lists active products with ${LOW_STOCK_THRESHOLD} units or fewer, the emptiest first, at ` +
            `most ${LOW_STOCK_LIST_LIMIT}.`,
          schema: catalogStatsSchema,
        },
        400: unexpectedQuery,
        401: unauthorized,
        403: forbidden,
        503: unavailable,
      },
    },
  },
} as const satisfies RouteTable;

export type AdminRouterDeps = {
  db: Database;
  /** auth-service, which requireAdmin asks whose session the request's cookie is. */
  authInternalUrl: string;
};

/** Mounted at adminRoutes.prefix, before the public routers. */
export function adminRouter({ db, authInternalUrl }: AdminRouterDeps): Router {
  const controller = new AdminController(new AdminService(new AdminRepository(db)));
  const router = express.Router();
  // api.md "Auth model": requireAdmin once, as the router's first line, so no admin route can exist without it, and
  // nothing (not even a check of the id or the body) runs for a caller who isn't an admin.
  router.use(requireAdmin({ authInternalUrl }));
  router.use(
    buildRouter(adminRoutes, {
      list: controller.list,
      create: controller.create,
      detail: controller.detail,
      update: controller.update,
      stock: controller.stock,
      stats: controller.stats,
    })
  );
  return router;
}
