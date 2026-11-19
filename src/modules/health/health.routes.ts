import * as z from "zod";
import type { RouteTable } from "../../http/routes.js";

/**
 * The health path the gateway routes here (contracts §2), as openapi.json documents it. service-kit's healthRouter
 * serves it, so this table has no router of its own: app.ts mounts healthRouter at GATEWAY_HEALTH_PATH, next to the
 * root /healthz that Docker polls and the document leaves out.
 */
export const healthRoutes = {
  prefix: "/api/catalog",
  routes: {
    health: {
      method: "get",
      path: "/healthz",
      summary: "The process is up; reports the deployed git SHA. It doesn't check the database (GET /readyz does).",
      guard: "public",
      responses: {
        200: {
          description: "Up. Sent with Cache-Control: no-store.",
          schema: z.object({ ok: z.literal(true), service: z.literal("catalog-service"), sha: z.string() }),
        },
      },
    },
  },
} as const satisfies RouteTable;

export const GATEWAY_HEALTH_PATH = `${healthRoutes.prefix}${healthRoutes.routes.health.path}`;
