import { errorBody, validate } from "@dmitra088/nextshop-service-kit";
import express, { type ErrorRequestHandler, type Request, type RequestHandler, type Router } from "express";
import * as z from "zod";

// The route-definition pattern (api.md "OpenAPI snapshot"): each module exports a RouteTable, its router is built from
// that table with buildRouter, and test/openapi.test.ts generates openapi.json from the same tables. A table's route
// can't be served without being documented, or documented with schemas other than the ones it validates with. Only
// the plumbing sits outside the tables: service-kit's health and readiness routes, and GET /api/catalog/openapi.json
// (http/openapi.ts), which serves the document itself.

export type Method = "get" | "post" | "put" | "patch" | "delete";

/**
 * Who may call a route. A guard is mounted once per router, never per route (api.md "Auth model"): requireAdmin is the
 * admin router's first line, and internalAuth sits on the /internal mount. So every route of a table has the same
 * guard. The OpenAPI document reports it, and leaves internal routes out.
 */
export type Guard = "public" | "admin" | "internal";

export type ResponseDefinition = {
  description: string;
  /** The JSON body as sent: times are ISO strings, never Date objects, so the schema describes the wire format. */
  schema: z.ZodType;
};

/** One route: what its router registers and validates, and what the OpenAPI document says about it. */
export type RouteDefinition = {
  method: Method;
  /** Under the table's prefix, in Express 5 syntax (`/products/:id`). There is no inline regex: `params` checks ids. */
  path: string;
  summary: string;
  guard: Guard;
  /**
   * A z.object of the path parameters. On public and admin routes a value that doesn't parse is answered 404 not_found
   * before the handler runs, because a malformed id names nothing, just like an unknown one (api.md "Ids"). On
   * internal routes, whose callers are services, it is the usual 400 validation_failed.
   */
  params?: z.ZodType;
  /**
   * A z.strictObject, so an unknown key is a 400 validation_failed. A route without one takes no query string at all:
   * buildRouter checks it against an empty strict schema, so any key is a 400 there too, and the route lists it.
   */
  query?: z.ZodType;
  /** A z.strictObject, like `query`. */
  body?: z.ZodType;
  /** Every status the route answers with, and its body. */
  responses: Readonly<Record<number, ResponseDefinition>>;
};

/**
 * A router's routes, keyed by name, and the prefix app.ts mounts the router at. Routes are registered in key order, so
 * list literal paths (`/products/batch`) before parameter paths (`/products/:id`).
 */
export type RouteTable = {
  prefix: string;
  routes: Readonly<Record<string, RouteDefinition>>;
};

/** One handler per route of the table: a missing handler, or one for a route that doesn't exist, is a type error. */
export type Handlers<T extends RouteTable> = { readonly [K in keyof T["routes"]]: RequestHandler };

/** A malformed path id is an unknown resource: 404 before any query runs, never a 400 or a 500. */
function paramsOrNotFound(schema: z.ZodType): RequestHandler {
  return (req, res, next) => {
    const parsed = schema.safeParse(req.params);
    if (!parsed.success) {
      res.status(404).json(errorBody("not_found", "Not found."));
      return;
    }
    req.params = parsed.data as Request["params"];
    next();
  };
}

/**
 * Express's router percent-decodes a route's path parameters while it matches the route, so an id with a malformed
 * escape (`/products/%zz`, or `%FF`, which isn't UTF-8) fails before any of the route's own checks run: the router
 * raises a URIError with status 400, which errorHandler would answer 400 bad_request. That id names nothing either, so
 * it gets the same 404 as one that fails the pattern. Every other error, a handler's included, goes on unchanged.
 */
const undecodableIdNotFound: ErrorRequestHandler = (error: unknown, _req, res, next) => {
  if (error instanceof URIError && (error as { status?: unknown }).status === 400) {
    res.status(404).json(errorBody("not_found", "Not found."));
    return;
  }
  next(error);
};

/**
 * What a route without a `query` checks its query string against. Every query string is validated by a strict schema
 * (api.md "Requests and responses"), so one with any key is a 400 even where the route takes no parameters.
 */
const NO_QUERY = z.strictObject({});

/** The middleware that checks a request against its route's schemas before the handler sees it. */
function requestChecks({ guard, params, query, body }: RouteDefinition): RequestHandler[] {
  // Internal routes report a bad path parameter with the other 400 issues; the rest answer it 404 on its own.
  const notFoundParams = guard === "internal" ? undefined : params;
  const checks = notFoundParams ? [paramsOrNotFound(notFoundParams)] : [];
  checks.push(validate({ params: notFoundParams ? undefined : params, query: query ?? NO_QUERY, body }));
  return checks;
}

/**
 * An Express router serving every route of `table` in its key order: each route's own checks (path ids, then
 * `validate()` on the query and body), then its handler. An id the router can't even percent-decode is a 404 as well,
 * except on internal routes. The guard isn't added here: the caller mounts it once, `router.use(requireAdmin(...))`
 * before this router, or `internalAuth()` on the /internal mount.
 */
export function buildRouter<T extends RouteTable>(table: T, handlers: Handlers<T>): Router {
  const guards = new Set(Object.values(table.routes).map((route) => route.guard));
  if (guards.size > 1) {
    const mixed = [...guards].join(", ");
    throw new Error(`the routes under ${table.prefix} mix the guards ${mixed}; a router has one guard`);
  }
  const router = express.Router();
  for (const [name, route] of Object.entries(table.routes)) {
    router.route(route.path)[route.method](...requestChecks(route), handlers[name as keyof T["routes"]]);
  }
  // Not on internal routes: their callers are services, which get a 400 for a malformed id (api.md "Ids").
  if (!guards.has("internal")) router.use(undecodableIdNotFound);
  return router;
}
