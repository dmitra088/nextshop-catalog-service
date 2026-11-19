import * as z from "zod";
import type { ResponseDefinition } from "./routes.js";

// Response bodies that several routes share, for their RouteDefinitions (and so for openapi.json).

/** One entry of a validation_failed error's `issues`, as service-kit's validate() reports it. */
const validationIssue = z.object({
  location: z.enum(["params", "query", "body", "headers"]),
  path: z.string(),
  message: z.string(),
  code: z.string(),
});

/**
 * service-kit's error envelope, `{ error: { code, message, ...details } }`, limited to the codes a route answers with
 * under one status. `details` are the per-code fields api.md lists next to `code` (`issues`, `lines`, `stock`).
 */
export function errorResponse(
  description: string,
  codes: readonly [string, ...string[]],
  details: z.ZodRawShape = {}
): ResponseDefinition {
  return {
    description,
    schema: z.object({ error: z.object({ code: z.enum(codes), message: z.string(), ...details }) }),
  };
}

/** The 400 of every route that validates its query or body. */
export const validationFailed = errorResponse("Some fields are missing or invalid.", ["validation_failed"], {
  issues: z.array(validationIssue),
});

/** The 503 of every route that reads catalog_db: what toAppError makes of SQLSTATE 40P01, 40001, 55P03 or 57014. */
export const dbBusy = errorResponse(
  "The database is busy (a deadlock, a lock or a statement timeout). Sent with Retry-After: 5.",
  ["db_busy"]
);

/**
 * The 400 of a route that takes no query string: buildRouter checks it against an empty strict schema, so any key is
 * refused, with validate()'s issues.
 */
export const unexpectedQuery: ResponseDefinition = {
  description: "The route takes no query parameters: a query string with any key is refused.",
  schema: validationFailed.schema,
};
