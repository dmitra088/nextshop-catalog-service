import { describe, expect, it } from "vitest";
import { DEV_DEFAULTS, envSchema, MIN_INTERNAL_API_TOKEN_LENGTH } from "../src/config/env.js";

/** Every production variable set to something valid, so a test can break exactly one. */
const PRODUCTION = {
  NODE_ENV: "production",
  DATABASE_URL: "postgres://catalog_user:secret@postgres:5432/catalog_db",
  AUTH_INTERNAL_URL: "http://auth-service:4000",
  PUBLIC_URL: "https://d1234.cloudfront.net",
  INTERNAL_API_TOKEN: "0123456789abcdef".repeat(4),
};

const issuesOf = (source: Record<string, string>) => {
  const result = envSchema.safeParse(source);
  return result.success ? [] : result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
};

describe("catalog-service env", () => {
  it("defaults to the local database and gateway outside production", () => {
    expect(envSchema.parse({})).toMatchObject({
      PORT: 4001,
      DATABASE_URL: "postgres://catalog_user:catalog_dev_password@127.0.0.1:55432/catalog_db",
      AUTH_INTERNAL_URL: "http://localhost:4000",
      PUBLIC_URL: "http://localhost:3000",
      GIT_SHA: "dev",
    });
  });

  it("requires real values in production", () => {
    const result = envSchema.safeParse({ NODE_ENV: "production" });
    expect(result.success).toBe(false);
    expect(result.success ? [] : result.error.issues.map((issue) => issue.path.join("."))).toEqual([
      "DATABASE_URL",
      "AUTH_INTERNAL_URL",
      "PUBLIC_URL",
      "INTERNAL_API_TOKEN",
    ]);
  });

  it("rejects malformed URLs", () => {
    expect(envSchema.safeParse({ DATABASE_URL: "mysql://x" }).success).toBe(false);
    expect(envSchema.safeParse({ AUTH_INTERNAL_URL: "auth-service:4000" }).success).toBe(false);
  });

  it("accepts a complete production environment", () => {
    expect(envSchema.parse(PRODUCTION)).toMatchObject({
      NODE_ENV: "production",
      PUBLIC_URL: "https://d1234.cloudfront.net",
      INTERNAL_API_TOKEN: PRODUCTION.INTERNAL_API_TOKEN,
    });
  });
});

describe("INTERNAL_API_TOKEN", () => {
  it("is required in production", () => {
    const { INTERNAL_API_TOKEN: _token, ...withoutToken } = PRODUCTION;
    expect(issuesOf(withoutToken)).toEqual(["INTERNAL_API_TOKEN: is required in production"]);
    // An empty line in an env file counts as missing, not as a token.
    expect(issuesOf({ ...PRODUCTION, INTERNAL_API_TOKEN: "" })).toEqual([
      "INTERNAL_API_TOKEN: is required in production",
    ]);
  });

  it("must be at least 32 characters in production", () => {
    expect(issuesOf({ ...PRODUCTION, INTERNAL_API_TOKEN: "x".repeat(31) })).toEqual([
      "INTERNAL_API_TOKEN: must be at least 32 characters",
    ]);
    expect(envSchema.parse({ ...PRODUCTION, INTERNAL_API_TOKEN: "x".repeat(32) }).INTERNAL_API_TOKEN).toBe(
      "x".repeat(32)
    );
  });

  it("falls back to the built-in development token outside production", () => {
    const token = "nextshop-dev-internal-token-not-a-secret";
    expect(DEV_DEFAULTS.INTERNAL_API_TOKEN).toBe(token);
    // internalAuth() rejects every request with a shorter token, so the default must be long enough itself.
    expect(token.length).toBeGreaterThanOrEqual(MIN_INTERNAL_API_TOKEN_LENGTH);
    expect(envSchema.parse({}).INTERNAL_API_TOKEN).toBe(token);
    expect(envSchema.parse({ NODE_ENV: "test", INTERNAL_API_TOKEN: "  " }).INTERNAL_API_TOKEN).toBe(token);
  });

  it("takes a .env value over the default, but never a short one", () => {
    // Like the README's `randomBytes(32).toString("base64url")`: 43 characters.
    const own = "Zt3q8Vb0yJ5nWc2kLr7pXe1uHs4oGa6dMf9iQb0yJ5n";
    expect(envSchema.parse({ INTERNAL_API_TOKEN: own }).INTERNAL_API_TOKEN).toBe(own);
    expect(issuesOf({ INTERNAL_API_TOKEN: "short" })).toEqual(["INTERNAL_API_TOKEN: must be at least 32 characters"]);
  });
});

describe("API_DOCS_ENABLED", () => {
  it("is on outside production and off in production unless set", () => {
    expect(envSchema.parse({}).API_DOCS_ENABLED).toBe(true);
    expect(envSchema.parse({ NODE_ENV: "test" }).API_DOCS_ENABLED).toBe(true);
    expect(envSchema.parse(PRODUCTION).API_DOCS_ENABLED).toBe(false);
    // An empty line in an env file keeps the default.
    expect(envSchema.parse({ ...PRODUCTION, API_DOCS_ENABLED: " " }).API_DOCS_ENABLED).toBe(false);
    expect(envSchema.parse({ API_DOCS_ENABLED: "" }).API_DOCS_ENABLED).toBe(true);
  });

  it("takes exactly true or false, in any environment", () => {
    expect(envSchema.parse({ ...PRODUCTION, API_DOCS_ENABLED: "true" }).API_DOCS_ENABLED).toBe(true);
    expect(envSchema.parse({ API_DOCS_ENABLED: "false" }).API_DOCS_ENABLED).toBe(false);
    for (const value of ["TRUE", "1", "yes", "on"]) {
      expect(issuesOf({ API_DOCS_ENABLED: value }), value).toHaveLength(1);
    }
  });
});
