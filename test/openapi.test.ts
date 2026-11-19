import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import * as z from "zod";
import type { RouteTable } from "../src/http/routes.js";
import { GATEWAY_HEALTH_PATH } from "../src/modules/health/health.routes.js";
import { isRouteTable, openApiDocument, type OpenApiDocument } from "./support/openapi.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const OPENAPI_FILE = join(ROOT, "openapi.json");
const MODULES = join(ROOT, "src", "modules");

/**
 * Every RouteTable exported by a src/modules/<module>/<module>.routes.ts file. The document is built from these, not
 * from a list someone has to remember to extend, so a new module's routes can't be left out of it.
 */
async function routeTables(): Promise<RouteTable[]> {
  const files = (await readdir(MODULES, { recursive: true }))
    .filter((file) => file.endsWith(".routes.ts"))
    .sort();
  const tables: RouteTable[] = [];
  for (const file of files) {
    const exports = (await import(pathToFileURL(join(MODULES, file)).href)) as Record<string, unknown>;
    tables.push(...Object.values(exports).filter(isRouteTable));
  }
  return tables;
}

async function generate(): Promise<OpenApiDocument> {
  const { version } = JSON.parse(await readFile(join(ROOT, "package.json"), "utf8")) as { version: string };
  const document = openApiDocument(await routeTables(), {
    title: "catalog-service",
    version,
    description:
      "NextShop's catalog API. Generated from the routes' zod schemas by test/openapi.test.ts; the contract is " +
      "docs/backend/api.md in nextshop-infra. The internal reservation API, /readyz and the root /healthz are " +
      "deliberately not part of it.",
  });
  // What the file holds once written: JSON.stringify drops undefined values.
  return JSON.parse(JSON.stringify(document)) as OpenApiDocument;
}

async function committedDocument(): Promise<unknown> {
  try {
    return JSON.parse(await readFile(OPENAPI_FILE, "utf8"));
  } catch (error) {
    throw new Error("openapi.json is missing or not JSON: run UPDATE_OPENAPI=1 npm test (Git Bash) and commit it", {
      cause: error,
    });
  }
}

describe("openapi.json", () => {
  it("matches the routes' zod schemas", async () => {
    const document = await generate();
    if (process.env.UPDATE_OPENAPI === "1") await writeFile(OPENAPI_FILE, `${JSON.stringify(document, null, 2)}\n`);
    expect(
      await committedDocument(),
      "openapi.json is stale: run UPDATE_OPENAPI=1 npm test (Git Bash) and commit the file"
    ).toEqual(document);
  });

  it("documents only /api/catalog: never /internal, /readyz or the root /healthz", async () => {
    const paths = Object.keys((await generate()).paths);
    expect(paths.length).toBeGreaterThan(0);
    for (const path of paths) {
      expect(path.startsWith("/api/catalog/"), path).toBe(true);
      expect(path.startsWith("/internal"), path).toBe(false);
      expect(path, path).not.toBe("/readyz");
      expect(path, path).not.toBe("/healthz");
    }
  });

  it("documents the health path the gateway checks, and the routes app.ts mounts", async () => {
    const { paths } = await generate();
    expect(GATEWAY_HEALTH_PATH).toBe("/api/catalog/healthz");
    // api.md's catalog-service routes table, without the internal reservation API: the health path, the public reads
    // and the admin routes.
    expect(Object.fromEntries(Object.entries(paths).map(([path, item]) => [path, Object.keys(item)]))).toEqual({
      [GATEWAY_HEALTH_PATH]: ["get"],
      "/api/catalog/departments": ["get"],
      "/api/catalog/products": ["get"],
      "/api/catalog/products/batch": ["get"],
      "/api/catalog/products/{id}": ["get"],
      "/api/catalog/search/refine": ["get"],
      "/api/catalog/admin/products": ["get", "post"],
      "/api/catalog/admin/products/{id}": ["get", "patch"],
      "/api/catalog/admin/products/{id}/stock": ["post"],
      "/api/catalog/admin/stats": ["get"],
    });
  });

  it("documents a 400 on every route a router serves: buildRouter checks every query string", async () => {
    for (const [path, item] of Object.entries((await generate()).paths)) {
      // service-kit's healthRouter serves the health path, outside buildRouter.
      if (path === GATEWAY_HEALTH_PATH) continue;
      for (const [method, operation] of Object.entries(item)) {
        expect(Object.keys(operation?.responses ?? {}), `${method} ${path}`).toContain("400");
      }
    }
  });

  it("documents the admin routes behind the session cookie, with api.md's request schemas", async () => {
    const { paths, components } = await generate();
    const admin = Object.entries(paths).filter(([path]) => path.startsWith("/api/catalog/admin/"));
    expect(admin).toHaveLength(4);
    for (const [path, item] of admin) {
      for (const [method, operation] of Object.entries(item)) {
        expect(operation?.security, `${method} ${path}`).toEqual([{ session: [] }]);
        expect(Object.keys(operation?.responses ?? {}), `${method} ${path}`).toEqual(
          expect.arrayContaining(["401", "403"])
        );
      }
    }
    expect(components?.securitySchemes.session).toMatchObject({ in: "cookie", name: "better-auth.session_token" });
    // The public reads need no session.
    expect(paths["/api/catalog/products"]?.get?.security).toBeUndefined();

    const bodyOf = (path: string, method: "post" | "patch") =>
      paths[path]?.[method]?.requestBody?.content["application/json"].schema as {
        properties: Record<string, unknown>;
        required?: string[];
        additionalProperties: unknown;
      };
    // Strict bodies: stock, rating, reviewCount, imageUrl and id aren't fields, so sending one is a 400.
    const create = bodyOf("/api/catalog/admin/products", "post");
    const patch = bodyOf("/api/catalog/admin/products/{id}", "patch");
    const fields = ["name", "brand", "path", "priceCents", "compareAtCents", "status", "colours"];
    for (const body of [create, patch]) {
      expect(body.additionalProperties).toBe(false);
      expect(Object.keys(body.properties)).toEqual(fields);
    }
    expect(create.required).toEqual(["name", "brand", "path", "priceCents"]);
    expect(patch.required).toBeUndefined();
    const stock = bodyOf("/api/catalog/admin/products/{id}/stock", "post");
    expect(stock).toMatchObject({ required: ["delta"], additionalProperties: false });
    expect(stock.properties.delta).toMatchObject({ type: "integer", minimum: -10_000, maximum: 10_000 });

    const list = paths["/api/catalog/admin/products"]?.get?.parameters ?? [];
    expect(list.map(({ name, required }) => ({ name, required }))).toEqual(
      ["page", "pageSize", "status"].map((name) => ({ name, required: false }))
    );
    expect(list.find(({ name }) => name === "pageSize")?.schema).toMatchObject({ maximum: 200, default: 12 });
  });

  it("documents the product list's query as api.md writes it", async () => {
    const parameters = (await generate()).paths["/api/catalog/products"]?.get?.parameters ?? [];
    expect(parameters.map(({ name, required }) => ({ name, required }))).toEqual(
      ["q", "path", "type", "min", "max", "rating", "deals", "sort", "page", "pageSize"].map((name) => ({
        name,
        required: false,
      }))
    );
    // type repeats (type=a&type=b): OpenAPI's default for a query array, style form with explode.
    expect(parameters.find(({ name }) => name === "type")?.schema).toMatchObject({ type: "array", maxItems: 20 });
    expect(parameters.find(({ name }) => name === "pageSize")?.schema).toMatchObject({ maximum: 48, default: 12 });
  });
});

describe("openApiDocument", () => {
  it("leaves internal routes out and turns Express parameters into OpenAPI ones", () => {
    const document = openApiDocument(
      [
        {
          prefix: "/internal",
          routes: {
            reserve: {
              method: "put",
              path: "/stock/reservations/:orderId",
              summary: "Reserve",
              guard: "internal",
              params: z.strictObject({ orderId: z.uuid() }),
              responses: { 200: { description: "Reserved", schema: z.object({ orderId: z.string() }) } },
            },
          },
        },
        {
          prefix: "/api/catalog/admin",
          routes: {
            product: {
              method: "get",
              path: "/products/:id",
              summary: "One product",
              guard: "admin",
              params: z.strictObject({ id: z.string().regex(/^[1-9]\d{0,8}$/) }),
              query: z.strictObject({ page: z.coerce.number().int().min(1).default(1), q: z.string().min(1) }),
              responses: { 200: { description: "The product", schema: z.object({ id: z.string() }) } },
            },
          },
        },
      ],
      { title: "test", version: "0.0.0", description: "test" }
    );

    expect(Object.keys(document.paths)).toEqual(["/api/catalog/admin/products/{id}"]);
    const operation = document.paths["/api/catalog/admin/products/{id}"]?.get;
    expect(operation?.parameters).toEqual([
      { name: "id", in: "path", required: true, schema: { type: "string", pattern: "^[1-9]\\d{0,8}$" } },
      {
        name: "page",
        in: "query",
        required: false,
        schema: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER, default: 1 },
      },
      { name: "q", in: "query", required: true, schema: { type: "string", minLength: 1 } },
    ]);
    expect(operation?.security).toEqual([{ session: [] }]);
    expect(document.components?.securitySchemes.session).toMatchObject({
      in: "cookie",
      name: "better-auth.session_token",
    });
  });

  it("refuses a route defined twice", () => {
    const route = {
      method: "get",
      path: "/products",
      summary: "Products",
      guard: "public",
      responses: { 200: { description: "OK", schema: z.object({}) } },
    } as const;
    const tables: RouteTable[] = [
      { prefix: "/api/catalog", routes: { list: route } },
      { prefix: "/api/catalog", routes: { again: route } },
    ];
    expect(() => openApiDocument(tables, { title: "test", version: "0.0.0", description: "test" })).toThrow(
      "GET /api/catalog/products is defined twice"
    );
  });
});
