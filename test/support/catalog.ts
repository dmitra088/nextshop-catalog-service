import { createLogger, type Logger } from "@dmitra088/nextshop-service-kit";
import { createApp } from "../../src/app.js";
import { envSchema, type Env } from "../../src/config/env.js";
import { cookieFor, type StubUser } from "./auth-stub.js";
import { freshDatabase, type TestDatabase } from "./db.js";
import { serve } from "./http.js";

// The service as the tests use it: the real app over real HTTP, on a fresh copy of the seeded catalog.

export type CatalogResponse<T> = {
  status: number;
  /** The Cache-Control header, which tells a public read's 200 from everything else. */
  cacheControl: string | null;
  /** Every 503 carries Retry-After: 5. */
  retryAfter: string | null;
  /** The id httpLogger gave the request, which every log line of the request carries as reqId. */
  requestId: string | null;
  body: T;
};

export type SendOptions = {
  /** Signs the request in with that stub user's session cookie (test/support/auth-stub.ts). */
  as?: StubUser;
  /** A raw Cookie header instead, for a session the stub doesn't know. */
  cookie?: string;
  /** Sent as JSON, with Content-Type: application/json. */
  body?: unknown;
};

export type Catalog = {
  /** This file's own clone: change product rows through `database.pool`, never in the dev databases. */
  database: TestDatabase;
  base: string;
  /** GETs `path` (with its query string) and parses the JSON answer. */
  get: <T = unknown>(path: string) => Promise<CatalogResponse<T>>;
  /** Any method, as `send()` below sends it. */
  send: <T = unknown>(method: string, path: string, options?: SendOptions) => Promise<CatalogResponse<T>>;
  close: () => Promise<void>;
};

export type CatalogOptions = {
  /** auth-service for requireAdmin: the stub's URL in the admin tests. Without it, the local default. */
  authInternalUrl?: string;
  /** A logger that collects lines (test/support/logs.ts), for tests that assert on them. Silent otherwise. */
  logger?: Logger;
};

/** The env the app under test runs with: the local defaults, a fixed SHA, and auth-service where the test says. */
export function testEnv({ authInternalUrl }: Pick<CatalogOptions, "authInternalUrl"> = {}): Env {
  return envSchema.parse({ NODE_ENV: "test", GIT_SHA: "abc1234", AUTH_INTERNAL_URL: authInternalUrl });
}

/** PUBLIC_URL outside production: the origin requireSameOrigin wants every write to come from. */
export const GATEWAY_ORIGIN = testEnv().PUBLIC_URL;

/**
 * Sends `method path` to the app at `base` and parses the JSON answer. Writes say they come from the gateway origin,
 * as web-kit's serviceFetch does, so requireSameOrigin lets them through to the guard under test.
 */
export async function send<T = unknown>(
  base: string,
  method: string,
  path: string,
  { as, cookie, body }: SendOptions = {}
): Promise<CatalogResponse<T>> {
  const headers: Record<string, string> = {};
  const sessionCookie = as === undefined ? cookie : cookieFor(as);
  if (sessionCookie !== undefined) headers.cookie = sessionCookie;
  if (method.toUpperCase() !== "GET") headers.origin = GATEWAY_ORIGIN;
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return {
    status: response.status,
    cacheControl: response.headers.get("cache-control"),
    retryAfter: response.headers.get("retry-after"),
    requestId: response.headers.get("x-request-id"),
    body: (text === "" ? undefined : JSON.parse(text)) as T,
  };
}

/** Starts the app on a fresh database. `close()` stops it and drops the database. */
export async function startCatalog(options: CatalogOptions = {}): Promise<Catalog> {
  const database = await freshDatabase();
  try {
    const env = testEnv(options);
    const logger = options.logger ?? createLogger("catalog-service", { level: "silent" });
    const served = await serve(createApp({ env, logger, pool: database.pool, db: database.db }));
    return {
      database,
      base: served.base,
      get: <T>(path: string) => send<T>(served.base, "GET", path),
      send: <T>(method: string, path: string, sendOptions?: SendOptions) =>
        send<T>(served.base, method, path, sendOptions),
      close: async () => {
        await served.close();
        await database.drop();
      },
    };
  } catch (error) {
    await database.drop();
    throw error;
  }
}

/** service-kit's error envelope, as the tests read it. */
export type ErrorEnvelope = {
  error: {
    code: string;
    message: string;
    issues?: { location: string; path: string; message: string; code: string }[];
    /** out_of_stock's detail on the admin stock delta. */
    stock?: number;
  };
};
