import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createLogger, createPool } from "@dmitra088/nextshop-service-kit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { envSchema } from "../src/config/env.js";
import { createDb } from "../src/db/client.js";
import { OPENAPI_FILE } from "../src/http/openapi.js";
import { serve, type Served } from "./support/http.js";

describe("catalog-service app", () => {
  const env = envSchema.parse({ NODE_ENV: "test", GIT_SHA: "abc1234", PUBLIC_URL: "http://localhost:3000" });
  // Never queried: these requests are answered before anything touches the database, and the pool connects lazily.
  const pool = createPool("postgres://catalog_test:unused@127.0.0.1:1/catalog_db");
  const logger = createLogger("catalog-service", { level: "silent" });
  const app = createApp({ env, logger, pool, db: createDb(pool) });
  let served: Served;

  beforeAll(async () => {
    served = await serve(app);
  });

  afterAll(async () => {
    await served.close();
    await pool.end();
  });

  it("serves both health paths with the SHA and no-store", async () => {
    for (const path of ["/healthz", "/api/catalog/healthz"]) {
      const response = await fetch(`${served.base}${path}`);
      expect(response.status, path).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toEqual({ ok: true, service: "catalog-service", sha: "abc1234" });
    }
  });

  it("trusts X-Forwarded-For only from private proxy addresses", () => {
    expect(app.get("trust proxy")).toBe("uniquelocal");
  });

  it("validates the query before anything else", async () => {
    const response = await fetch(`${served.base}/api/catalog/products?sort=cheapest&page=0`);
    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const body = (await response.json()) as { error: { code: string; issues: { path: string }[] } };
    expect(body.error.code).toBe("validation_failed");
    expect(body.error.issues.map((issue) => issue.path)).toEqual(["sort", "page"]);
  });

  it("only accepts JSON writes from the gateway origin", async () => {
    const form = await fetch(`${served.base}/api/catalog/products`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", origin: "http://localhost:3000" },
      body: "name=x",
    });
    expect(form.status).toBe(415);
    expect(form.headers.get("cache-control")).toBe("private, no-store");

    const crossSite = await fetch(`${served.base}/api/catalog/products`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://evil.example",
        cookie: "better-auth.session_token=x",
      },
      body: "{}",
    });
    expect(crossSite.status).toBe(403);
    expect(crossSite.headers.get("cache-control")).toBe("private, no-store");
  });

  it("answers unknown routes with a JSON 404 that is never cached", async () => {
    const response = await fetch(`${served.base}/api/catalog/nope`);
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ error: { code: "not_found", message: "Not found." } });
  });

  it("serves the committed openapi.json for the dev gateway's Swagger UI", async () => {
    // The repo root's file: the one test/openapi.test.ts keeps in step with the routes.
    expect(OPENAPI_FILE).toBe(fileURLToPath(new URL("../openapi.json", import.meta.url)));
    const response = await fetch(`${served.base}/api/catalog/openapi.json`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const document = (await response.json()) as { openapi: string; paths: Record<string, unknown> };
    expect(document).toEqual(JSON.parse(await readFile(OPENAPI_FILE, "utf8")));
    expect(document.openapi).toBe("3.1.0");
    expect(Object.keys(document.paths)).toContain("/api/catalog/products");
  });

  it("serves no openapi.json with API_DOCS_ENABLED=false, as production does by default", async () => {
    const off = envSchema.parse({ NODE_ENV: "test", API_DOCS_ENABLED: "false" });
    const docsOff = await serve(createApp({ env: off, logger, pool, db: createDb(pool) }));
    try {
      const response = await fetch(`${docsOff.base}/api/catalog/openapi.json`);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: { code: "not_found", message: "Not found." } });
    } finally {
      await docsOff.close();
    }
  });
});
