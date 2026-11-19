import * as z from "zod";
import type { Method, RouteDefinition, RouteTable } from "../../src/http/routes.js";

// Builds the OpenAPI 3.1 document from the route tables the routers are built from (api.md "OpenAPI snapshot").
// Request schemas are converted as zod parses input (io "input": defaults make a field optional) and responses as the
// service sends output (io "output").

type JsonSchema = Record<string, unknown>;

type Parameter = { name: string; in: "path" | "query"; required: boolean; schema: JsonSchema };

type Operation = {
  summary: string;
  parameters?: Parameter[];
  requestBody?: { required: boolean; content: { "application/json": { schema: JsonSchema } } };
  security?: Record<string, string[]>[];
  responses: Record<string, { description: string; content: { "application/json": { schema: JsonSchema } } }>;
};

export type OpenApiDocument = {
  openapi: "3.1.0";
  info: { title: string; version: string; description: string };
  paths: Record<string, Partial<Record<Method, Operation>>>;
  components?: { securitySchemes: Record<string, JsonSchema> };
};

const METHOD_ORDER: readonly Method[] = ["get", "post", "put", "patch", "delete"];

/** requireAdmin asks auth-service whose Better Auth session cookie the request carries. */
const SESSION_SCHEME = "session";
const SECURITY_SCHEMES = {
  [SESSION_SCHEME]: {
    type: "apiKey",
    in: "cookie",
    name: "better-auth.session_token",
    description: "Better Auth's session cookie. An admin route answers 401 without a session, 403 for a customer.",
  },
};

/** zod's JSON Schema without its `$schema` key: OpenAPI 3.1 sets the dialect for the whole document. */
function jsonSchema(schema: z.core.$ZodType, io: "input" | "output"): JsonSchema {
  const { $schema: _dialect, ...rest } = z.toJSONSchema(schema, { io }) as JsonSchema;
  return rest;
}

/**
 * Whether a missing value parses: `.optional()`, `.default()` and preprocessed lists do. The JSON Schema of a
 * z.preprocess field doesn't show it, so the field itself is asked.
 */
const acceptsMissing = (schema: z.core.$ZodType): boolean => z.safeParse(schema, undefined).success;

function fieldsOf(schema: z.ZodType | undefined, location: "path" | "query", where: string): Parameter[] {
  if (schema === undefined) return [];
  if (!(schema instanceof z.ZodObject)) throw new Error(`${where}: the ${location} schema must be a z.object`);
  return Object.entries(schema.shape as Record<string, z.core.$ZodType>).map(([name, field]) => ({
    name,
    in: location,
    // OpenAPI requires every path parameter to be required.
    required: location === "path" || !acceptsMissing(field),
    schema: jsonSchema(field, "input"),
  }));
}

function operationOf(route: RouteDefinition, where: string): Operation {
  const parameters = [...fieldsOf(route.params, "path", where), ...fieldsOf(route.query, "query", where)];
  const responses = Object.fromEntries(
    Object.entries(route.responses).map(([status, { description, schema }]) => [
      status,
      { description, content: { "application/json": { schema: jsonSchema(schema, "output") } } },
    ])
  );
  return {
    summary: route.summary,
    ...(parameters.length > 0 ? { parameters } : {}),
    ...(route.body === undefined
      ? {}
      : {
          requestBody: {
            required: !acceptsMissing(route.body),
            content: { "application/json": { schema: jsonSchema(route.body, "input") } },
          },
        }),
    ...(route.guard === "admin" ? { security: [{ [SESSION_SCHEME]: [] }] } : {}),
    responses,
  };
}

/** Express's `/products/:id` is OpenAPI's `/products/{id}`. */
const openApiPath = (path: string) => path.replace(/:(\w+)/g, "{$1}");

/**
 * The document for `tables`. Internal routes are left out (they are service-to-service, behind X-Internal-Token), and
 * paths and methods come out sorted, so the committed file only changes when a route does.
 */
export function openApiDocument(tables: readonly RouteTable[], info: OpenApiDocument["info"]): OpenApiDocument {
  const operations = new Map<string, Partial<Record<Method, Operation>>>();
  let usesSession = false;
  for (const table of tables) {
    for (const route of Object.values(table.routes)) {
      if (route.guard === "internal") continue;
      const path = openApiPath(`${table.prefix}${route.path}`);
      const where = `${route.method.toUpperCase()} ${path}`;
      const item = operations.get(path) ?? {};
      if (item[route.method]) throw new Error(`${where} is defined twice`);
      item[route.method] = operationOf(route, where);
      operations.set(path, item);
      usesSession ||= route.guard === "admin";
    }
  }
  const paths = Object.fromEntries(
    [...operations.keys()].sort().map((path) => {
      const item = operations.get(path) ?? {};
      return [path, Object.fromEntries(METHOD_ORDER.filter((method) => item[method]).map((m) => [m, item[m]]))];
    })
  );
  return {
    openapi: "3.1.0",
    info,
    paths,
    ...(usesSession ? { components: { securitySchemes: SECURITY_SCHEMES } } : {}),
  };
}

/** A module export that is a RouteTable: a prefix and named routes that each have a method, path and guard. */
export function isRouteTable(value: unknown): value is RouteTable {
  if (typeof value !== "object" || value === null) return false;
  const { prefix, routes } = value as { prefix?: unknown; routes?: unknown };
  if (typeof prefix !== "string" || typeof routes !== "object" || routes === null) return false;
  return Object.values(routes).every((route) => {
    const { method, path, guard } = (route ?? {}) as Partial<RouteDefinition>;
    return typeof method === "string" && typeof path === "string" && typeof guard === "string";
  });
}
