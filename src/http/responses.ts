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

/**
 * The 400 of a route that takes a JSON body: the body (or a rule the handler checks, such as a product's path) doesn't
 * match, with `issues`; or body-parser couldn't read it as JSON at all.
 */
export const invalidBody: ResponseDefinition = {
  description:
    "validation_failed: some fields are missing or invalid (issues). invalid_json or bad_request: the body " +
    "couldn't be read as JSON.",
  schema: z.union([
    validationFailed.schema,
    errorResponse("The body isn't JSON.", ["invalid_json", "bad_request"]).schema,
  ]),
};

/** express.json's 100 kB cap on every write. */
export const payloadTooLarge = errorResponse("The body is over 100 kB.", ["payload_too_large"]);

/** requireJson: a write whose body or Content-Type isn't JSON. */
export const unsupportedMediaType = errorResponse("The body isn't sent as JSON (Content-Type: application/json).", [
  "unsupported_media_type",
]);

/** requireUser and requireAdmin: no valid session cookie. */
export const unauthorized = errorResponse("No valid session: sign in first.", ["unauthorized"]);

/** An unknown or malformed id, answered before any query in the malformed case. */
export const notFound = errorResponse("An unknown or malformed id.", ["not_found"]);

/** The backstop behind a handler's own checks: a foreign key (23503) or CHECK (23514) that Postgres refused. */
export const constraintViolation = errorResponse("The change breaks a data rule the database enforces.", [
  "constraint_violation",
]);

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
