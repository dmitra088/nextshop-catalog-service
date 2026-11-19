import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createLogger } from "@dmitra088/nextshop-service-kit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { PRIVATE_NO_STORE } from "../src/http/cache.js";
import { adminRoutes } from "../src/modules/admin/admin.routes.js";
import type { AdminProduct, AdminProductPage, CatalogStats } from "../src/modules/admin/admin.schema.js";
import type { Product } from "../src/modules/products/products.schema.js";
import { ADMIN, adminProduct, ageProduct, timestampsOf } from "./support/admin.js";
import { cookieFor, startAuthStub, type AuthStub, type StubUser } from "./support/auth-stub.js";
import { GATEWAY_ORIGIN, send, startCatalog, testEnv, type Catalog, type ErrorEnvelope } from "./support/catalog.js";
import { serve } from "./support/http.js";

const NOT_FOUND = { error: { code: "not_found", message: "Not found." } };
const UNAUTHORIZED = { error: { code: "unauthorized", message: "Sign in to continue." } };
const FORBIDDEN = { error: { code: "forbidden", message: "This needs an admin account." } };

const NO_SUCH_CATEGORY = "No category has this path.";
const HAS_SUBCATEGORIES = "This category has subcategories: choose one of them.";
const HAS_NUL = "Must not contain a NUL character (U+0000).";

/** validate()'s 400, with one issue per entry, each on the body. */
const validationFailed = (...issues: { path: string; message: string; code?: string }[]) => ({
  error: {
    code: "validation_failed",
    message: "Some fields are missing or invalid.",
    issues: issues.map(({ path, message, code }) => ({ location: "body", path, message, code: code ?? "custom" })),
  },
});

/** What Postgres' own error text looks like. None of it may reach a client (api.md "Postgres errors"). */
const POSTGRES_TEXT =
  /violat|constraint|relation|column|null value|foreign key|duplicate key|syntax|failed query|params:/i;

/** api.md's POST /admin/products example. */
const ORGANISER = {
  name: "Walnut Desk Organiser",
  brand: "Hearth",
  path: ["office", "desk"],
  priceCents: 4500,
  compareAtCents: null,
  status: "draft",
  colours: [],
};

/** What api.md's example answers, without the timestamps. */
const ORGANISER_CREATED = {
  id: "73",
  name: "Walnut Desk Organiser",
  brand: "Hearth",
  priceCents: 4500,
  compareAtCents: null,
  currency: "USD",
  rating: 0,
  reviewCount: 0,
  path: ["office", "desk"],
  colours: [],
  imageUrl: null,
  status: "draft",
  stock: 0,
};

/** Product 1 as seeded (api.md's GET /admin/products example, with its seeded stock), without the timestamps. */
const MONITOR = {
  id: "1",
  name: "Studio Over-Ear Monitor, matte black",
  brand: "Aurelis Audio",
  priceCents: 24800,
  compareAtCents: 29900,
  currency: "USD",
  rating: 4.4,
  reviewCount: 1284,
  path: ["electronics", "audio", "headphones"],
  colours: [
    { name: "Matte black", hex: "#171717" },
    { name: "Sand", hex: "#c9c5bd" },
    { name: "Slate", hex: "#5c6470" },
  ],
  imageUrl: null,
  status: "active",
  stock: 100,
};

/** Paths that name no leaf: a category with types, and slugs that don't exist at their level. */
const NOT_A_LEAF: [path: string[], message: string][] = [
  [["electronics", "audio"], HAS_SUBCATEGORIES],
  [["electronics", "computers"], HAS_SUBCATEGORIES],
  [["electronics", "nope"], NO_SUCH_CATEGORY],
  [["nope", "kitchen"], NO_SUCH_CATEGORY],
  [["home", "kitchen", "pans"], NO_SUCH_CATEGORY],
  // A subcategory's slug is only a leaf under its own category.
  [["electronics", "headphones"], NO_SUCH_CATEGORY],
  [["electronics", "audio", "laptops"], NO_SUCH_CATEGORY],
  [["electronics", "accessories"], NO_SUCH_CATEGORY],
  [["apparel", "computers", "accessories"], NO_SUCH_CATEGORY],
];

const ids = (items: readonly { id: string }[]) => items.map((item) => item.id);

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => String(from + index));

/** A valid body for each admin route: with an admin's session nothing would refuse it, so only the guard can. */
const SAMPLE_BODIES: Record<keyof typeof adminRoutes.routes, unknown> = {
  list: undefined,
  create: ORGANISER,
  detail: undefined,
  update: { name: "Renamed" },
  stock: { delta: 1 },
  stats: undefined,
};

/** One request per admin route, from the route table itself, so a route added later can't be left out. */
const EVERY_ROUTE = Object.entries(adminRoutes.routes).map(([name, route]) => ({
  method: route.method.toUpperCase(),
  path: `${adminRoutes.prefix}${route.path.replace(":id", "15")}`,
  body: SAMPLE_BODIES[name as keyof typeof adminRoutes.routes],
}));

let stub: AuthStub;

beforeAll(async () => {
  stub = await startAuthStub();
});

afterAll(async () => {
  await stub?.close();
});

/** The app on a fresh clone, with requireAdmin asking the stub. */
const startAdminCatalog = () => startCatalog({ authInternalUrl: stub.url });

const productCount = async (catalog: Catalog): Promise<number> =>
  Number((await catalog.database.pool.query<{ n: string }>("SELECT count(*) AS n FROM products")).rows[0]?.n);

describe("who may call the admin routes", () => {
  let catalog: Catalog;

  beforeAll(async () => {
    catalog = await startAdminCatalog();
  });

  afterAll(async () => {
    await catalog?.close();
  });

  it("covers every route of the admin table", () => {
    expect(EVERY_ROUTE.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "GET /api/catalog/admin/products",
      "POST /api/catalog/admin/products",
      "GET /api/catalog/admin/products/15",
      "PATCH /api/catalog/admin/products/15",
      "POST /api/catalog/admin/products/15/stock",
      "GET /api/catalog/admin/stats",
    ]);
  });

  it("answers 401 unauthorized, private, no-store, without a session on every route", async () => {
    for (const { method, path, body } of EVERY_ROUTE) {
      // No cookie, a session auth-service doesn't know (null), and cookies that aren't a session at all.
      for (const cookie of [undefined, "better-auth.session_token=expired", "theme=dark"]) {
        const answer = await catalog.send(method, path, { cookie, body });
        expect(answer.status, `${method} ${path} with ${cookie}`).toBe(401);
        expect(answer.body).toEqual(UNAUTHORIZED);
        expect(answer.cacheControl).toBe(PRIVATE_NO_STORE);
      }
    }
  });

  it("answers 403 forbidden, private, no-store, to a signed-in customer on every route", async () => {
    for (const { method, path, body } of EVERY_ROUTE) {
      for (const user of ["user-a", "user-b"] as const satisfies readonly StubUser[]) {
        const answer = await catalog.send(method, path, { as: user, body });
        expect(answer.status, `${method} ${path} as ${user}`).toBe(403);
        expect(answer.body).toEqual(FORBIDDEN);
        expect(answer.cacheControl).toBe(PRIVATE_NO_STORE);
      }
    }
    // None of those requests got as far as a handler.
    expect(await productCount(catalog)).toBe(72);
    expect(await adminProduct(catalog, "15")).toMatchObject({ name: "Braided USB-C Cable, 2 m", stock: 100 });
  });

  it("asks auth-service before checking anything else, so only an admin learns what is wrong", async () => {
    const cases: [method: string, path: string, body: unknown, adminStatus: number][] = [
      ["GET", `${ADMIN}/products/abc`, undefined, 404],
      ["GET", `${ADMIN}/products/%zz`, undefined, 404],
      ["GET", `${ADMIN}/products?pageSize=999`, undefined, 400],
      ["GET", `${ADMIN}/stats?full=1`, undefined, 400],
      ["POST", `${ADMIN}/products`, { stock: 5 }, 400],
      ["PATCH", `${ADMIN}/products/0`, {}, 404],
      ["POST", `${ADMIN}/products/abc/stock`, { delta: 0 }, 404],
      ["GET", `${ADMIN}/nope`, undefined, 404],
    ];
    for (const [method, path, body, adminStatus] of cases) {
      expect((await catalog.send(method, path, { body })).status, `${method} ${path}`).toBe(401);
      expect((await catalog.send(method, path, { as: "user-a", body })).status, `${method} ${path}`).toBe(403);
      const answer = await catalog.send(method, path, { as: "admin", body });
      expect(answer.status, `${method} ${path}`).toBe(adminStatus);
      expect(answer.cacheControl).toBe(PRIVATE_NO_STORE);
    }
  });

  it("lets an admin through, forwarding the cookie to auth-service", async () => {
    stub.calls.length = 0;
    const answer = await catalog.send("GET", `${ADMIN}/stats`, { as: "admin" });
    expect(answer.status).toBe(200);
    expect(answer.cacheControl).toBe(PRIVATE_NO_STORE);
    expect(stub.calls).toEqual([
      { path: "/api/auth/get-session", cookie: cookieFor("admin"), forwardedFor: undefined },
    ]);
  });

  it("answers 503 auth_unavailable with Retry-After: 5 when auth-service fails, never 401", async () => {
    const failing = createServer((_req, res) => {
      res.writeHead(500, { "content-type": "application/json" }).end("{}");
    });
    await new Promise<void>((resolve) => failing.listen(0, "127.0.0.1", resolve));
    const authInternalUrl = `http://127.0.0.1:${(failing.address() as AddressInfo).port}`;
    const { pool, db } = catalog.database;
    const logger = createLogger("catalog-service", { level: "silent" });
    const served = await serve(createApp({ env: testEnv({ authInternalUrl }), logger, pool, db }));
    try {
      for (const { method, path, body } of EVERY_ROUTE) {
        const answer = await send<ErrorEnvelope>(served.base, method, path, { as: "admin", body });
        expect(answer.status, `${method} ${path}`).toBe(503);
        expect(answer.body.error.code).toBe("auth_unavailable");
        expect(answer.retryAfter).toBe("5");
        expect(answer.cacheControl).toBe(PRIVATE_NO_STORE);
      }
    } finally {
      await served.close();
      await new Promise<void>((resolve) => failing.close(() => resolve()));
    }
    expect(await productCount(catalog)).toBe(72);
  });
});

describe("query strings on the admin routes", () => {
  let catalog: Catalog;

  beforeAll(async () => {
    catalog = await startAdminCatalog();
  });

  afterAll(async () => {
    await catalog?.close();
  });

  it("refuses a query key the route doesn't take, on every route, and writes nothing", async () => {
    for (const { method, path, body } of EVERY_ROUTE) {
      const answer = await catalog.send<ErrorEnvelope>(method, `${path}?full=1`, { as: "admin", body });
      expect(answer.status, `${method} ${path}`).toBe(400);
      expect(answer.cacheControl).toBe(PRIVATE_NO_STORE);
      expect(answer.body, `${method} ${path}`).toEqual({
        error: {
          code: "validation_failed",
          message: "Some fields are missing or invalid.",
          issues: [{ location: "query", path: "", message: 'Unrecognized key: "full"', code: "unrecognized_keys" }],
        },
      });
    }
    // Neither the create, the rename nor the delta happened.
    expect(await productCount(catalog)).toBe(72);
    expect(await adminProduct(catalog, "15")).toMatchObject({ name: "Braided USB-C Cable, 2 m", stock: 100 });
  });
});

describe("POST /api/catalog/admin/products", () => {
  let catalog: Catalog;

  beforeAll(async () => {
    catalog = await startAdminCatalog();
  });

  afterAll(async () => {
    await catalog?.close();
  });

  const create = (body: unknown) => catalog.send<AdminProduct>("POST", `${ADMIN}/products`, { as: "admin", body });

  /** The highest product id now: a refused create must leave the next one untouched. */
  const lastId = async () =>
    Number((await catalog.database.pool.query<{ id: number }>("SELECT max(id) AS id FROM products")).rows[0]?.id);

  it("creates api.md's example as product 73: a draft with no stock, rating or reviews", async () => {
    const { status, cacheControl, body } = await create(ORGANISER);
    expect(status).toBe(201);
    expect(cacheControl).toBe(PRIVATE_NO_STORE);
    expect(body).toEqual({ ...ORGANISER_CREATED, ...(await timestampsOf(catalog, 73)) });
    expect(body.createdAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    expect(body.updatedAt).toBe(body.createdAt);
    expect(adminRoutes.routes.create.responses[201].schema.parse(body)).toEqual(body);

    // The admin API reads it back the same; the public reads don't show a draft.
    expect(await adminProduct(catalog, "73")).toEqual(body);
    expect((await catalog.get("/api/catalog/products/73")).body).toEqual(NOT_FOUND);
  });

  it("defaults to a draft without a compare-at price or colours", async () => {
    const { status, body } = await create({
      name: "Stoneware Mug",
      brand: "Hearth",
      path: ["home", "kitchen"],
      priceCents: 1600,
    });
    expect(status).toBe(201);
    expect(body).toMatchObject({
      compareAtCents: null,
      status: "draft",
      colours: [],
      stock: 0,
      path: ["home", "kitchen"],
    });
  });

  it("trims the names, lower-cases the hex, keeps the colour order and can start active on a subcategory", async () => {
    const { status, body } = await create({
      name: "  Closed-Back Studio Headphone  ",
      brand: " Harlow ",
      path: ["electronics", "audio", "headphones"],
      priceCents: 19900,
      compareAtCents: 24900,
      status: "active",
      colours: [
        { name: " Walnut ", hex: "#6B4F3A" },
        { name: "Matte black", hex: "#171717" },
      ],
    });
    expect(status).toBe(201);
    const colours = [
      { name: "Walnut", hex: "#6b4f3a" },
      { name: "Matte black", hex: "#171717" },
    ];
    expect(body).toMatchObject({ name: "Closed-Back Studio Headphone", brand: "Harlow", status: "active", colours });
    // Active, so the shop shows it at once, with no stock until an admin adds some.
    const shown = await catalog.get<Product>(`/api/catalog/products/${body.id}`);
    expect(shown.status).toBe(200);
    expect(shown.body).toMatchObject({ path: ["electronics", "audio", "headphones"], colours, stock: 0 });
  });

  it("refuses stock, rating, reviewCount, imageUrl and id: the strict schema doesn't take them", async () => {
    const before = await lastId();
    for (const extra of [{ stock: 5 }, { rating: 5 }, { reviewCount: 10 }, { imageUrl: "https://x.example/a.png" }]) {
      const { status, body } = await create({ ...ORGANISER, ...extra });
      const [key] = Object.keys(extra);
      expect(status, key).toBe(400);
      expect(body, key).toEqual(
        validationFailed({ path: "", message: `Unrecognized key: "${key}"`, code: "unrecognized_keys" })
      );
    }
    expect((await create({ ...ORGANISER, id: "80" })).status).toBe(400);
    expect(await lastId()).toBe(before);
  });

  it("refuses a path that isn't an existing leaf, with an issue on path and no Postgres text", async () => {
    const before = await lastId();
    for (const [path, message] of NOT_A_LEAF) {
      const { status, cacheControl, body } = await create({ ...ORGANISER, path });
      expect(status, path.join("/")).toBe(400);
      expect(cacheControl).toBe(PRIVATE_NO_STORE);
      expect(body, path.join("/")).toEqual(validationFailed({ path: "path", message }));
      expect(JSON.stringify(body)).not.toMatch(POSTGRES_TEXT);
    }
    // zod's own rules for path: two or three slugs.
    const tooShort = await create({ ...ORGANISER, path: ["office"] });
    expect(tooShort.status).toBe(400);
    expect((tooShort.body as unknown as ErrorEnvelope).error.issues?.map((issue) => issue.path)).toEqual(["path"]);
    expect(await lastId()).toBe(before);
  });

  it("refuses a compareAtCents at or below the price, and writes nothing", async () => {
    const before = await lastId();
    for (const compareAtCents of [4500, 4499, 1]) {
      const { status, body } = await create({ ...ORGANISER, compareAtCents });
      expect(status, String(compareAtCents)).toBe(400);
      expect(body).toEqual(
        validationFailed({
          path: "compareAtCents",
          message: "Must be above priceCents, or null when the product isn't on sale.",
        })
      );
    }
    expect(await lastId()).toBe(before);
    expect((await create({ ...ORGANISER, compareAtCents: 4501 })).status).toBe(201);
  });

  it("refuses colour names that repeat, ignoring case", async () => {
    const before = await lastId();
    const { status, body } = await create({
      ...ORGANISER,
      colours: [
        { name: "Walnut", hex: "#6b4f3a" },
        { name: "Oak", hex: "#c8a165" },
        { name: "WALNUT", hex: "#000000" },
        { name: " oak ", hex: "#111111" },
      ],
    });
    expect(status).toBe(400);
    const message = "Another colour of this product already has this name.";
    expect(body).toEqual(validationFailed({ path: "colours.2.name", message }, { path: "colours.3.name", message }));
    expect(await lastId()).toBe(before);
  });

  it("refuses a NUL in the name, the brand or a colour name, which Postgres text can't hold", async () => {
    const before = await lastId();
    const walnut = { name: "Walnut", hex: "#6b4f3a" };
    const cases: [body: unknown, path: string][] = [
      [{ ...ORGANISER, name: "Walnut\u0000Desk Organiser" }, "name"],
      [{ ...ORGANISER, brand: "Hearth\u0000" }, "brand"],
      [{ ...ORGANISER, colours: [walnut, { name: "\u0000", hex: "#000000" }] }, "colours.1.name"],
    ];
    for (const [body, path] of cases) {
      const answer = await create(body);
      expect(answer.status, path).toBe(400);
      expect(answer.cacheControl, path).toBe(PRIVATE_NO_STORE);
      expect(answer.body, path).toEqual(validationFailed({ path, message: HAS_NUL }));
    }
    // Every field with one, in one answer.
    const all = await create({
      ...ORGANISER,
      name: "a\u0000",
      brand: "b\u0000",
      colours: [{ ...walnut, name: "c\u0000" }],
    });
    expect((all.body as unknown as ErrorEnvelope).error.issues?.map((issue) => issue.path)).toEqual([
      "name",
      "brand",
      "colours.0.name",
    ]);
    expect(await lastId()).toBe(before);
  });

  it("reports every rule a body breaks in one answer", async () => {
    const { status, body } = await create({
      ...ORGANISER,
      path: ["electronics", "audio"],
      compareAtCents: 100,
      colours: [
        { name: "Red", hex: "#ff0000" },
        { name: "red", hex: "#ee0000" },
      ],
    });
    expect(status).toBe(400);
    expect((body as unknown as ErrorEnvelope).error.issues?.map((issue) => issue.path)).toEqual([
      "path",
      "compareAtCents",
      "colours.1.name",
    ]);
  });

  it("answers a body that isn't JSON with 400 invalid_json, and one sent as a form with 415", async () => {
    const headers = { cookie: cookieFor("admin"), origin: GATEWAY_ORIGIN };
    const broken = await fetch(`${catalog.base}${ADMIN}/products`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: "{",
    });
    expect(broken.status).toBe(400);
    expect(((await broken.json()) as ErrorEnvelope).error.code).toBe("invalid_json");
    const form = await fetch(`${catalog.base}${ADMIN}/products`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/x-www-form-urlencoded" },
      body: "name=x",
    });
    expect(form.status).toBe(415);
  });

  it("gives the next product the next id: the refused bodies used none", async () => {
    const before = await lastId();
    const { status, body } = await create({ ...ORGANISER, name: "Walnut Pen Tray" });
    expect(status).toBe(201);
    expect(body.id).toBe(String(before + 1));
  });
});

describe("GET /api/catalog/admin/products and /products/:id", () => {
  let catalog: Catalog;

  const list = (query = "") => catalog.send<AdminProductPage>("GET", `${ADMIN}/products${query}`, { as: "admin" });

  beforeAll(async () => {
    catalog = await startAdminCatalog();
    // Product 2 a draft and product 3 archived: admins see both.
    await catalog.database.pool.query("UPDATE products SET status = 'draft' WHERE id = 2");
    await catalog.database.pool.query("UPDATE products SET status = 'archived' WHERE id = 3");
  });

  afterAll(async () => {
    await catalog?.close();
  });

  it("lists every status by id, 12 a page by default", async () => {
    const { status, cacheControl, body } = await list();
    expect(status).toBe(200);
    expect(cacheControl).toBe(PRIVATE_NO_STORE);
    expect({ ...body, items: ids(body.items) }).toEqual({ items: range(1, 12), total: 72, page: 1, pageCount: 6 });
    expect(body.items[0]).toEqual({ ...MONITOR, ...(await timestampsOf(catalog, 1)) });
    expect(body.items.slice(1, 3).map(({ id, status: productStatus }) => [id, productStatus])).toEqual([
      ["2", "draft"],
      ["3", "archived"],
    ]);
  });

  it("loads the whole catalog with pageSize=200, as the admin table does", async () => {
    const { body } = await list("?pageSize=200");
    expect({ ...body, items: ids(body.items) }).toEqual({ items: range(1, 72), total: 72, page: 1, pageCount: 1 });
    // Parsing strips undocumented keys, so this holds only if every field is documented.
    expect(adminRoutes.routes.list.responses[200].schema.parse(body)).toEqual(body);
  });

  it("filters by status", async () => {
    expect(ids((await list("?status=draft")).body.items)).toEqual(["2"]);
    expect(ids((await list("?status=archived")).body.items)).toEqual(["3"]);
    const active = (await list("?status=active&pageSize=200")).body;
    expect(active.total).toBe(70);
    expect(ids(active.items)).toEqual(range(1, 72).filter((id) => id !== "2" && id !== "3"));
  });

  it("answers the last page for a page past the end", async () => {
    const { body } = await list("?page=99&pageSize=10");
    expect({ ...body, items: ids(body.items) }).toEqual({ items: range(71, 72), total: 72, page: 8, pageCount: 8 });
  });

  it("refuses a pageSize over 200, a status that doesn't exist and keys it doesn't know", async () => {
    for (const [query, path] of [
      ["?pageSize=201", "pageSize"],
      ["?pageSize=0", "pageSize"],
      ["?status=pending", "status"],
      ["?sort=price-asc", ""],
    ]) {
      const { status, cacheControl, body } = await list(query);
      expect(status, query).toBe(400);
      expect(cacheControl).toBe(PRIVATE_NO_STORE);
      expect((body as unknown as ErrorEnvelope).error.issues?.map((issue) => [issue.location, issue.path])).toEqual([
        ["query", path],
      ]);
    }
  });

  it("answers one product in any status, drafts included", async () => {
    expect(await adminProduct(catalog, "1")).toEqual({ ...MONITOR, ...(await timestampsOf(catalog, 1)) });
    expect(await adminProduct(catalog, "2")).toMatchObject({ id: "2", status: "draft" });
    const archived = await adminProduct(catalog, "3");
    expect(archived).toMatchObject({ id: "3", status: "archived", stock: 3 });
    expect(adminRoutes.routes.detail.responses[200].schema.parse(archived)).toEqual(archived);
  });

  it("answers an unknown or malformed id with 404 not_found", async () => {
    // The last three aren't valid percent-encoding of UTF-8: Express's router can't decode them.
    for (const id of ["73", "999999999", "abc", "0", "01", "1234567890", "%zz", "%E0%A4%A", "%FF"]) {
      const { status, cacheControl, body } = await catalog.send("GET", `${ADMIN}/products/${id}`, { as: "admin" });
      expect(status, id).toBe(404);
      expect(cacheControl).toBe(PRIVATE_NO_STORE);
      expect(body, id).toEqual(NOT_FOUND);
    }
  });
});

describe("PATCH /api/catalog/admin/products/:id", () => {
  let catalog: Catalog;

  beforeAll(async () => {
    catalog = await startAdminCatalog();
  });

  afterAll(async () => {
    await catalog?.close();
  });

  const patch = (id: string, body: unknown) =>
    catalog.send<AdminProduct>("PATCH", `${ADMIN}/products/${id}`, { as: "admin", body });

  /** Sends `body`, expects it refused with these issues, and checks the product didn't change at all. */
  async function expectRefused(id: string, body: unknown, expected: unknown): Promise<void> {
    const before = await adminProduct(catalog, id);
    const answer = await patch(id, body);
    expect(answer.status, JSON.stringify(body)).toBe(400);
    expect(answer.cacheControl).toBe(PRIVATE_NO_STORE);
    expect(answer.body, JSON.stringify(body)).toEqual(expected);
    expect(JSON.stringify(answer.body)).not.toMatch(POSTGRES_TEXT);
    // Every field, colours and updatedAt included: nothing was written.
    expect(await adminProduct(catalog, id), JSON.stringify(body)).toEqual(before);
  }

  it("applies api.md's example: the new product goes active with its one colour", async () => {
    const created = await catalog.send<AdminProduct>("POST", `${ADMIN}/products`, { as: "admin", body: ORGANISER });
    expect(created.status).toBe(201);
    await ageProduct(catalog, 73);
    const before = await adminProduct(catalog, "73");

    const { status, cacheControl, body } = await patch("73", {
      status: "active",
      colours: [{ name: "Walnut", hex: "#6B4F3A" }],
    });
    expect(status).toBe(200);
    expect(cacheControl).toBe(PRIVATE_NO_STORE);
    expect(body).toEqual({
      ...ORGANISER_CREATED,
      colours: [{ name: "Walnut", hex: "#6b4f3a" }],
      status: "active",
      ...(await timestampsOf(catalog, 73)),
    });
    expect(body.createdAt).toBe(before.createdAt);
    expect(Date.parse(body.updatedAt)).toBeGreaterThan(Date.parse(before.updatedAt));
    expect(adminRoutes.routes.update.responses[200].schema.parse(body)).toEqual(body);
    // Active now, so the shop shows it.
    const shown = await catalog.get<Product>("/api/catalog/products/73");
    expect(shown.status).toBe(200);
    expect(shown.body.colours).toEqual([{ name: "Walnut", hex: "#6b4f3a" }]);
  });

  it("changes only the fields sent", async () => {
    await ageProduct(catalog, 15);
    const before = await adminProduct(catalog, "15");
    const { status, body } = await patch("15", { name: "Braided USB-C Cable, 3 m" });
    expect(status).toBe(200);
    const { updatedAt, ...rest } = body;
    const { updatedAt: previous, ...unchanged } = before;
    expect(rest).toEqual({ ...unchanged, name: "Braided USB-C Cable, 3 m" });
    expect(Date.parse(updatedAt)).toBeGreaterThan(Date.parse(previous));
  });

  it("replaces the colours as a set, in the order sent", async () => {
    const first = await patch("1", {
      colours: [
        { name: "Slate", hex: "#5C6470" },
        { name: "Walnut", hex: "#6b4f3a" },
      ],
    });
    expect(first.status).toBe(200);
    expect(first.body.colours).toEqual([
      { name: "Slate", hex: "#5c6470" },
      { name: "Walnut", hex: "#6b4f3a" },
    ]);
    const { rows } = await catalog.database.pool.query(
      "SELECT position, name, hex FROM product_colours WHERE product_id = 1 ORDER BY position"
    );
    expect(rows).toEqual([
      { position: 0, name: "Slate", hex: "#5c6470" },
      { position: 1, name: "Walnut", hex: "#6b4f3a" },
    ]);
    // The rest of the product is as it was; an empty list removes every colour.
    expect(first.body).toMatchObject({ name: MONITOR.name, priceCents: MONITOR.priceCents, stock: 100 });
    expect((await patch("1", { colours: [] })).body.colours).toEqual([]);
    expect((await catalog.get<Product>("/api/catalog/products/1")).body.colours).toEqual([]);
  });

  it("moves a product to another leaf and changes its status", async () => {
    const { status, body } = await patch("29", { path: ["home", "storage"], status: "archived" });
    expect(status).toBe(200);
    expect(body).toMatchObject({ id: "29", path: ["home", "storage"], status: "archived" });
    expect((await catalog.get<Product>("/api/catalog/products/29")).body).toMatchObject({
      path: ["home", "storage"],
      status: "archived",
    });
    expect((await patch("29", { path: ["electronics", "computers", "accessories"], status: "draft" })).status).toBe(
      200
    );
    expect((await catalog.get("/api/catalog/products/29")).status).toBe(404);
  });

  it("refuses stock with 400 validation_failed and leaves the row unchanged", async () => {
    const before = await adminProduct(catalog, "6");
    for (const body of [{ stock: 0 }, { name: "Sport Clip Earphone", stock: 500 }]) {
      const answer = await patch("6", body);
      expect(answer.status, JSON.stringify(body)).toBe(400);
      expect((answer.body as unknown as ErrorEnvelope).error).toMatchObject({ code: "validation_failed" });
      expect((answer.body as unknown as ErrorEnvelope).error.issues).toContainEqual({
        location: "body",
        path: "",
        message: 'Unrecognized key: "stock"',
        code: "unrecognized_keys",
      });
    }
    expect(await adminProduct(catalog, "6")).toEqual(before);
  });

  it("refuses the other fields that aren't editable, and an empty body", async () => {
    for (const key of ["rating", "reviewCount", "imageUrl", "id", "currency", "createdAt"]) {
      await expectRefused(
        "6",
        { [key]: key === "rating" ? 5 : "x" },
        {
          error: {
            code: "validation_failed",
            message: "Some fields are missing or invalid.",
            issues: [
              { location: "body", path: "", message: `Unrecognized key: "${key}"`, code: "unrecognized_keys" },
              { location: "body", path: "", message: "Send at least one field.", code: "custom" },
            ],
          },
        }
      );
    }
    await expectRefused("6", {}, validationFailed({ path: "", message: "Send at least one field." }));
  });

  it("refuses a path that isn't an existing leaf, with an issue on path and no Postgres text", async () => {
    for (const [path, message] of NOT_A_LEAF) {
      await expectRefused("6", { path, name: "Renamed" }, validationFailed({ path: "path", message }));
    }
  });

  it("refuses a compareAtCents at or below the merged price, and leaves the row unchanged", async () => {
    // Product 1 sells at 24800 cents, down from 29900.
    const onCompareAt = validationFailed({
      path: "compareAtCents",
      message: "Must be above priceCents, or null when the product isn't on sale.",
    });
    await expectRefused("1", { compareAtCents: 24800 }, onCompareAt);
    await expectRefused("1", { compareAtCents: 100, name: "Renamed" }, onCompareAt);
    await expectRefused("1", { priceCents: 30000, compareAtCents: 29999 }, onCompareAt);
    // A new price alone, at or above the stored compare-at price: the issue is on the field that was sent.
    for (const priceCents of [29900, 35000]) {
      await expectRefused(
        "1",
        { priceCents },
        validationFailed({
          path: "priceCents",
          message: "Must be below the product's compare-at price (compareAtCents).",
        })
      );
    }

    // Raising both together, or ending the sale, is fine.
    expect((await patch("1", { priceCents: 29900, compareAtCents: 34900 })).body).toMatchObject({
      priceCents: 29900,
      compareAtCents: 34900,
    });
    expect((await patch("1", { compareAtCents: null })).body).toMatchObject({
      priceCents: 29900,
      compareAtCents: null,
    });
    // Without a compare-at price, any price is allowed.
    expect((await patch("1", { priceCents: 50000 })).status).toBe(200);
  });

  it("refuses colour names that repeat, ignoring case, and keeps the old colours", async () => {
    await expectRefused(
      "5",
      {
        colours: [
          { name: "Sand", hex: "#c9c5bd" },
          { name: "sand", hex: "#c9c5bd" },
        ],
      },
      validationFailed({ path: "colours.1.name", message: "Another colour of this product already has this name." })
    );
  });

  it("refuses a NUL in the name, the brand or a colour name, and leaves the row unchanged", async () => {
    await expectRefused("6", { name: "Renamed\u0000" }, validationFailed({ path: "name", message: HAS_NUL }));
    await expectRefused("6", { brand: "\u0000" }, validationFailed({ path: "brand", message: HAS_NUL }));
    await expectRefused(
      "6",
      { colours: [{ name: "Slate\u0000", hex: "#5c6470" }] },
      validationFailed({ path: "colours.0.name", message: HAS_NUL })
    );
  });

  it("answers an unknown or malformed id with 404 not_found", async () => {
    for (const id of ["999", "999999999", "abc", "0", "%zz", "%FF"]) {
      const { status, body } = await patch(id, { name: "Renamed" });
      expect(status, id).toBe(404);
      expect(body, id).toEqual(NOT_FOUND);
    }
    // A malformed id is answered before the body is looked at.
    expect((await patch("abc", { stock: 1 })).status).toBe(404);
    expect((await patch("%zz", { stock: 1 })).status).toBe(404);
  });
});

describe("GET /api/catalog/admin/stats", () => {
  let catalog: Catalog;

  const stats = async (): Promise<CatalogStats> => {
    const { status, cacheControl, body } = await catalog.send<CatalogStats>("GET", `${ADMIN}/stats`, { as: "admin" });
    expect(status).toBe(200);
    expect(cacheControl).toBe(PRIVATE_NO_STORE);
    expect(adminRoutes.routes.stats.responses[200].schema.parse(body)).toEqual(body);
    return body;
  };

  const execute = (text: string) => catalog.database.pool.query(text);

  /** The seeded names of `ids`, to check the low-stock list's. */
  async function namesOf(productIds: readonly string[]): Promise<Map<string, string>> {
    const { rows } = await catalog.database.pool.query<{ id: number; name: string }>(
      "SELECT id, name FROM products WHERE id = ANY($1::int[])",
      [productIds.map(Number)]
    );
    return new Map(rows.map(({ id, name }) => [String(id), name]));
  }

  beforeAll(async () => {
    catalog = await startAdminCatalog();
  });

  afterAll(async () => {
    await catalog?.close();
  });

  it("counts the seeded catalog: its four low-stock items, the emptiest first", async () => {
    expect(await stats()).toEqual({
      products: { total: 72, draft: 0, active: 72, archived: 0 },
      departments: 12,
      featuredDepartments: 6,
      outOfStock: 0,
      lowStock: [
        { id: "13", name: "Integrated Stereo Amplifier", stock: 2 },
        { id: "3", name: "Open-Back Reference Headphone", stock: 3 },
        { id: "21", name: "Compact Mirrorless Camera Body", stock: 4 },
        { id: "44", name: "Non-Slip Yoga Mat", stock: 5 },
      ],
    });
  });

  it("counts every status, and only active products as out of stock or low", async () => {
    await execute("UPDATE products SET status = 'archived' WHERE id IN (1, 3)");
    await execute("UPDATE products SET status = 'draft' WHERE id = 5");
    // Product 1 is archived, so its empty shelf isn't an alert; product 22 is active and sold out.
    await execute("UPDATE products SET stock = 0 WHERE id IN (1, 22)");
    // A new product is a draft with no stock: counted as a draft, not as out of stock.
    const created = await catalog.send("POST", `${ADMIN}/products`, { as: "admin", body: ORGANISER });
    expect(created.status).toBe(201);

    expect(await stats()).toEqual({
      products: { total: 73, draft: 2, active: 69, archived: 2 },
      departments: 12,
      featuredDepartments: 6,
      outOfStock: 1,
      lowStock: [
        { id: "22", name: "35 mm f/1.8 Prime Lens", stock: 0 },
        { id: "13", name: "Integrated Stereo Amplifier", stock: 2 },
        { id: "21", name: "Compact Mirrorless Camera Body", stock: 4 },
        { id: "44", name: "Non-Slip Yoga Mat", stock: 5 },
      ],
    });
  });

  it("lists at most 20 low-stock products, by stock and then id", async () => {
    await execute("UPDATE products SET status = 'active', stock = 100 WHERE id <= 72");
    // Products 30 to 59 hold 0 to 5 units, five products at each level.
    await execute("UPDATE products SET stock = id % 6 WHERE id BETWEEN 30 AND 59");
    const low = range(30, 59)
      .map((id) => ({ id, stock: Number(id) % 6 }))
      .sort((a, b) => a.stock - b.stock || Number(a.id) - Number(b.id))
      .slice(0, 20);

    const { lowStock, outOfStock, products } = await stats();
    expect(lowStock.map(({ id, stock }) => ({ id, stock }))).toEqual(low);
    expect(lowStock.map(({ stock }) => stock)).toEqual([0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 3, 3, 3, 3, 3]);
    const names = await namesOf(ids(lowStock));
    expect(lowStock.every(({ id, name }) => names.get(id) === name)).toBe(true);
    expect(outOfStock).toBe(5);
    expect(products).toEqual({ total: 73, draft: 1, active: 72, archived: 0 });
  });
});
