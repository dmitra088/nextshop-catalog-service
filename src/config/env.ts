import * as z from "zod";

/** Local defaults (contracts §3), so `npm run dev` works without a .env. Production must set every one of them. */
export const DEV_DEFAULTS = {
  DATABASE_URL: "postgres://catalog_user:catalog_dev_password@127.0.0.1:55432/catalog_db",
  AUTH_INTERNAL_URL: "http://localhost:4000",
  PUBLIC_URL: "http://localhost:3000",
  /**
   * order-service sends the same built-in token outside production, so the two services work together without a .env.
   * It is deliberately not a secret: production refuses to start without its own (SSM internal-api-token).
   */
  INTERNAL_API_TOKEN: "nextshop-dev-internal-token-not-a-secret",
} as const;

/** service-kit's internalAuth() rejects every request when its token is shorter, so a shorter one can't start. */
export const MIN_INTERNAL_API_TOKEN_LENGTH = 32;

const emptyAsUnset = (value: unknown) => (typeof value === "string" && value.trim() === "" ? undefined : value);

const optional = z.preprocess(emptyAsUnset, z.string().trim().optional());

/** Exactly "true" or "false"; empty or unset leaves the choice to NODE_ENV. */
const flag = z.preprocess(emptyAsUnset, z.enum(["true", "false"]).optional());

const isHttpUrl = (value: string) => {
  try {
    const { protocol } = new URL(value);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
};

export const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: z.coerce.number().int().min(1).max(65_535).default(4001),
    DATABASE_URL: optional.refine((value) => value === undefined || /^postgres(ql)?:\/\//.test(value), {
      message: "must be a postgres:// connection URL",
    }),
    /** auth-service on the internal network, for requireUser/requireAdmin. */
    AUTH_INTERNAL_URL: optional.refine((value) => value === undefined || isHttpUrl(value), {
      message: "must be an http(s) URL such as http://auth-service:4000",
    }),
    /** The gateway origin; writes must come from it (requireSameOrigin). */
    PUBLIC_URL: optional.refine((value) => value === undefined || isHttpUrl(value), {
      message: "must be an http(s) URL such as https://d1234.cloudfront.net",
    }),
    /**
     * What order-service sends as X-Internal-Token on its /internal calls (internalAuth). A value that is set must be
     * long enough everywhere, not only in production: a short one would make every internal call fail with 401.
     */
    INTERNAL_API_TOKEN: optional.refine(
      (value) => value === undefined || value.length >= MIN_INTERNAL_API_TOKEN_LENGTH,
      { message: `must be at least ${MIN_INTERNAL_API_TOKEN_LENGTH} characters` }
    ),
    /**
     * Serve the committed openapi.json at GET /api/catalog/openapi.json, for the dev gateway's Swagger UI
     * (http://localhost:3000/api/docs). Unset, it is on outside production and off in production.
     */
    API_DOCS_ENABLED: flag,
    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
    GIT_SHA: z.string().trim().min(1).default("dev"),
  })
  .transform((env, ctx) => {
    const required = (key: keyof typeof DEV_DEFAULTS): string => {
      const value = env[key];
      if (value !== undefined) return value;
      if (env.NODE_ENV === "production") {
        ctx.addIssue({ code: "custom", path: [key], message: "is required in production" });
      }
      return DEV_DEFAULTS[key];
    };
    return {
      ...env,
      DATABASE_URL: required("DATABASE_URL"),
      AUTH_INTERNAL_URL: required("AUTH_INTERNAL_URL"),
      PUBLIC_URL: new URL(required("PUBLIC_URL")).origin,
      INTERNAL_API_TOKEN: required("INTERNAL_API_TOKEN"),
      API_DOCS_ENABLED:
        env.API_DOCS_ENABLED === undefined ? env.NODE_ENV !== "production" : env.API_DOCS_ENABLED === "true",
    };
  });

export type Env = z.output<typeof envSchema>;
