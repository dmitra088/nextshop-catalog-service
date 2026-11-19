import { errorHandler, notFoundHandler } from "@dmitra088/nextshop-service-kit";
import express, { type RequestHandler } from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as z from "zod";
import { buildRouter, type Handlers, type RouteTable } from "../src/http/routes.js";
import { serve, type Served } from "./support/http.js";

const ok = { 200: { description: "OK", schema: z.object({}) } };
const productId = z.string().regex(/^[1-9]\d{0,8}$/);

const publicRoutes = {
  prefix: "/api/catalog",
  routes: {
    // Literal before parameter: registered in key order, so /things/batch never reaches /things/:id.
    batch: { method: "get", path: "/things/batch", summary: "Batch", guard: "public", responses: ok },
    thing: {
      method: "get",
      path: "/things/:id",
      summary: "One",
      guard: "public",
      params: z.strictObject({ id: productId }),
      query: z.strictObject({ full: z.enum(["0", "1"]).optional() }),
      responses: ok,
    },
  },
} as const satisfies RouteTable;

const internalRoutes = {
  prefix: "/internal",
  routes: {
    thing: {
      method: "put",
      path: "/things/:id",
      summary: "Internal",
      guard: "internal",
      params: z.strictObject({ id: productId }),
      body: z.strictObject({ qty: z.number().int().min(1) }),
      responses: ok,
    },
  },
} as const satisfies RouteTable;

/** Answers with the route's name and what the handler received after the checks. */
const echo =
  (name: string): RequestHandler =>
  (req, res) => {
    res.json({ name, params: req.params, query: req.query, body: req.body as unknown });
  };

describe("buildRouter", () => {
  let served: Served;

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use(publicRoutes.prefix, buildRouter(publicRoutes, { batch: echo("batch"), thing: echo("thing") }));
    app.use(internalRoutes.prefix, buildRouter(internalRoutes, { thing: echo("internal") }));
    app.use(notFoundHandler);
    app.use(errorHandler);
    served = await serve(app);
  });

  afterAll(async () => {
    await served?.close();
  });

  const call = async (path: string, init?: RequestInit) => {
    const response = await fetch(`${served.base}${path}`, init);
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };

  it("registers routes in table order, so a literal path wins over a parameter", async () => {
    expect(await call("/api/catalog/things/batch")).toMatchObject({ status: 200, body: { name: "batch" } });
    expect(await call("/api/catalog/things/12")).toMatchObject({
      status: 200,
      body: { name: "thing", params: { id: "12" } },
    });
  });

  it("answers a malformed id on a public route with 404 not_found", async () => {
    for (const id of ["abc", "0", "01", "1234567890", "-1"]) {
      expect(await call(`/api/catalog/things/${id}`), id).toEqual({
        status: 404,
        body: { error: { code: "not_found", message: "Not found." } },
      });
    }
  });

  it("answers an id that isn't valid percent-encoding with the same 404, not the router's 400", async () => {
    // %zz and the cut-off escapes aren't percent-encoding at all; %FF, %C0%80 and %ED%A0%80 are, but not of UTF-8.
    for (const id of ["%zz", "%", "%E0%A4%A", "%FF", "%C0%80", "%ED%A0%80", "12%zz"]) {
      expect(await call(`/api/catalog/things/${id}?full=1`), id).toEqual({
        status: 404,
        body: { error: { code: "not_found", message: "Not found." } },
      });
    }
    // A valid escape is decoded before the id is checked.
    expect(await call("/api/catalog/things/%31%32")).toMatchObject({ status: 200, body: { params: { id: "12" } } });
    // Internal routes keep a 400 for it, as for any malformed id.
    const internal = await call("/internal/things/%zz", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ qty: 1 }),
    });
    expect(internal.status).toBe(400);
  });

  it("validates the query with the route's strict schema", async () => {
    const { status, body } = await call("/api/catalog/things/12?full=1&extra=x");
    expect(status).toBe(400);
    expect(body).toMatchObject({ error: { code: "validation_failed", issues: [{ location: "query" }] } });
  });

  it("refuses any query string on a route that declares no query", async () => {
    expect(await call("/api/catalog/things/batch?full=1")).toEqual({
      status: 400,
      body: {
        error: {
          code: "validation_failed",
          message: "Some fields are missing or invalid.",
          issues: [{ location: "query", path: "", message: 'Unrecognized key: "full"', code: "unrecognized_keys" }],
        },
      },
    });
    // On an internal route the query's issue comes with the body's.
    const internal = await call("/internal/things/12?full=1", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ qty: 0 }),
    });
    const issues = [{ location: "query" }, { location: "body", path: "qty" }];
    expect(internal).toMatchObject({ status: 400, body: { error: { code: "validation_failed", issues } } });
  });

  it("answers a malformed id on an internal route with 400 validation_failed", async () => {
    const { status, body } = await call("/internal/things/abc", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ qty: 0 }),
    });
    expect(status).toBe(400);
    expect(body).toMatchObject({
      error: {
        code: "validation_failed",
        issues: [
          { location: "params", path: "id" },
          { location: "body", path: "qty" },
        ],
      },
    });
  });

  it("refuses a table whose routes have different guards", () => {
    const mixed = {
      prefix: "/api/catalog",
      routes: {
        open: { method: "get", path: "/a", summary: "A", guard: "public", responses: ok },
        admin: { method: "get", path: "/b", summary: "B", guard: "admin", responses: ok },
      },
    } as const satisfies RouteTable;
    expect(() => buildRouter(mixed, { open: echo("open"), admin: echo("admin") })).toThrow(/mix the guards/);
  });

  it("needs exactly one handler per route (npm run typecheck proves the two errors below)", () => {
    // @ts-expect-error -- the `thing` route has no handler
    const missing: Handlers<typeof publicRoutes> = { batch: echo("batch") };
    // @ts-expect-error -- `extra` names no route
    const extra: Handlers<typeof publicRoutes> = { batch: echo("batch"), thing: echo("thing"), extra: echo("x") };
    expect([missing, extra]).toHaveLength(2);
  });
});
