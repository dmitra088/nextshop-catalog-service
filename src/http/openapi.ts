import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Router } from "express";

/** Where the dev gateway's Swagger UI (http://localhost:3000/api/docs, dev/api-docs in nextshop-infra) reads it. */
export const OPENAPI_PATH = "/api/catalog/openapi.json";

/**
 * The committed openapi.json at the repo root. src/http/ under tsx and dist/http/ in the image both sit two levels
 * below it; the Dockerfile copies it to /app/openapi.json.
 */
export const OPENAPI_FILE = fileURLToPath(new URL("../../openapi.json", import.meta.url));

/**
 * GET /api/catalog/openapi.json: the committed document, which test/openapi.test.ts keeps equal to the route tables.
 * It is read on every request, so a regenerated file shows up without a restart. The route isn't in the document
 * itself, and app.ts mounts it only when API_DOCS_ENABLED is on.
 */
export function openApiRouter(file: string = OPENAPI_FILE): Router {
  const router = Router();
  router.get(OPENAPI_PATH, async (_req, res) => {
    res.type("application/json").send(await readFile(file, "utf8"));
  });
  return router;
}
