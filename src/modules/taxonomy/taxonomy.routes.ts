import type { Router } from "express";
import type { Database } from "../../db/client.js";
import { PUBLIC_READ } from "../../http/cache.js";
import { dbBusy, unexpectedQuery } from "../../http/responses.js";
import { buildRouter, type RouteTable } from "../../http/routes.js";
import { TaxonomyController } from "./taxonomy.controller.js";
import { TaxonomyRepository } from "./taxonomy.repository.js";
import { departmentsSchema } from "./taxonomy.schema.js";
import { TaxonomyService } from "./taxonomy.service.js";

/** The taxonomy read. Labels and links stay in web-kit's static taxonomy; the zones take the counts from here. */
export const taxonomyRoutes = {
  prefix: "/api/catalog",
  routes: {
    departments: {
      method: "get",
      path: "/departments",
      summary:
        "The taxonomy with active-product counts at all three levels: departments, categories and subcategories " +
        "in position order, including those with no products.",
      guard: "public",
      responses: {
        200: { description: `The whole tree. Cache-Control: ${PUBLIC_READ}.`, schema: departmentsSchema },
        400: unexpectedQuery,
        503: dbBusy,
      },
    },
  },
} as const satisfies RouteTable;

/** Mounted at taxonomyRoutes.prefix. */
export function taxonomyRouter(db: Database): Router {
  const controller = new TaxonomyController(new TaxonomyService(new TaxonomyRepository(db)));
  return buildRouter(taxonomyRoutes, { departments: controller.departments });
}
