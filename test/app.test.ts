import type { AddressInfo } from "node:net";
import { createLogger, createPool } from "@dmitra088/nextshop-service-kit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { envSchema } from "../src/config/env.js";
import { createDb } from "../src/db/client.js";

describe("catalog-service skeleton", () => {
  const env = envSchema.parse({ NODE_ENV: "test", GIT_SHA: "abc1234", PUBLIC_URL: "http://localhost:3000" });
  // Never queried: the pool only connects on first use, and the skeleton answers 501 before touching it.
  const pool = createPool("postgres://catalog_user:unused@127.0.0.1:1/catalog_db");
  const app = createApp({ env, logger: createLogger("catalog-service", { level: "silent" }), db: createDb(pool) });
  let server: ReturnType<typeof app.listen>;
  let base = "";

  beforeAll(async () => {
    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => resolve());
    });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await pool.end();
  });

  it("serves both health paths with the SHA and no-store", async () => {
    for (const path of ["/healthz", "/api/catalog/healthz"]) {
      const response = await fetch(`${base}${path}`);
      expect(response.status, path).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toEqual({ ok: true, service: "catalog-service", sha: "abc1234" });
    }
  });

  it("answers the example route with 501 until Phase 2", async () => {
    const response = await fetch(`${base}/api/catalog/products?q=headphones&sort=price-asc`);
    expect(response.status).toBe(501);
    expect(await response.json()).toEqual({
      error: { code: "not_implemented", message: "Arrives in Phase 2; the zones use web-kit mock data until then." },
    });
  });

  it("validates the query before anything else", async () => {
    const response = await fetch(`${base}/api/catalog/products?sort=cheapest&page=0`);
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: { code: string; issues: { path: string }[] } };
    expect(body.error.code).toBe("validation_failed");
    expect(body.error.issues.map((issue) => issue.path)).toEqual(["sort", "page"]);
  });

  it("only accepts JSON writes from the gateway origin", async () => {
    const form = await fetch(`${base}/api/catalog/products`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", origin: "http://localhost:3000" },
      body: "name=x",
    });
    expect(form.status).toBe(415);

    const crossSite = await fetch(`${base}/api/catalog/products`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://evil.example", cookie: "better-auth.session_token=x" },
      body: "{}",
    });
    expect(crossSite.status).toBe(403);
  });

  it("answers unknown routes with a JSON 404", async () => {
    const response = await fetch(`${base}/api/catalog/nope`);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: { code: "not_found", message: "Not found." } });
  });
});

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
    ]);
  });

  it("rejects malformed URLs", () => {
    expect(envSchema.safeParse({ DATABASE_URL: "mysql://x" }).success).toBe(false);
    expect(envSchema.safeParse({ AUTH_INTERNAL_URL: "auth-service:4000" }).success).toBe(false);
  });
});
