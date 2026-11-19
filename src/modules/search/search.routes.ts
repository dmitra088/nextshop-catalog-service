import type { Router } from "express";
import type { Database } from "../../db/client.js";
import { PUBLIC_READ } from "../../http/cache.js";
import { dbBusy, validationFailed } from "../../http/responses.js";
import { buildRouter, type RouteTable } from "../../http/routes.js";
import { SearchController } from "./search.controller.js";
import { SearchRepository } from "./search.repository.js";
import { refineQuery, refineSchema } from "./search.schema.js";
import { SearchService } from "./search.service.js";

/** The search page's "Refine within" rail. The search results themselves are GET /products?q=. */
export const searchRoutes = {
  prefix: "/api/catalog",
  routes: {
    refine: {
      method: "get",
      path: "/search/refine",
      summary:
        "Active products matching q, counted per department, with no other filter. Departments without a match " +
        "are left out; an empty list means nothing matched.",
      guard: "public",
      query: refineQuery,
      responses: {
        200: { description: `Departments in taxonomy order. Cache-Control: ${PUBLIC_READ}.`, schema: refineSchema },
        400: validationFailed,
        503: dbBusy,
      },
    },
  },
} as const satisfies RouteTable;

/** Mounted at searchRoutes.prefix. */
export function searchRouter(db: Database): Router {
  const controller = new SearchController(new SearchService(new SearchRepository(db)));
  return buildRouter(searchRoutes, { refine: controller.refine });
}
