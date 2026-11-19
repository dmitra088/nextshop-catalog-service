#!/usr/bin/env node
// Writes two files from the PUBLISHED @dmitra088/nextshop-web-kit 0.1.0, as docs/backend/database.md ("The catalog
// seed migration") and execution-plan.md (B2, task 6) specify:
//
// - migrations/<NNNN>_seed-catalog.sql, the catalog seed, from commerce/taxonomy.js and commerce/catalog.js;
// - test/fixtures/catalog-parity.json, what test/parity.test.ts expects, computed with web-kit's own runCatalogQuery
//   and searchCatalog (commerce/catalog-query.js) and productsUnder (commerce/catalog.js).
//
// Plain Node, no dependencies, kept out of the image. From the workspace root (Git Bash):
//
//   # First run only, while migrations/ has no *_seed-catalog migration. 0001_seed-catalog exists now, so skip it:
//   # drizzle-kit generate --custom always appends a new, empty migration.
//   npm exec -w services/catalog-service -- drizzle-kit generate --custom --name=seed-catalog
//   tmp=$(mktemp -d)
//   npm install --prefix "$tmp" --userconfig=.npmrc --no-save --no-package-lock --omit=peer --ignore-scripts \
//     @dmitra088/nextshop-web-kit@0.1.0
//   WEB_KIT_DIR="$tmp/node_modules/@dmitra088/nextshop-web-kit" node services/catalog-service/scripts/generate-seed.mjs
//
// Never point WEB_KIT_DIR at the workspace copy of web-kit: it loses its product data in B4. Once the SQL is merged
// nothing regenerates it; seeded data changes through new migrations. The output is deterministic, so a later run
// leaves an identical seed file alone and writes the same fixture again. It refuses to overwrite a seed that differs,
// or to run while the journal has more than one *_seed-catalog entry.
//
// The parity fixture is one JSON object (the cases are listed under "Parity fixture" below):
//
//   listings     40 or more cases for GET /api/catalog/products, each
//                { name, url, query, webKit: { scope, query }, expected: { ids, total, page, pageCount, facets } }:
//     query      api.md's parameters exactly as the test sends them: string values in api.md's units (min and max in
//                cents, deals "0" or "1", pageSize "12" or absent) and type an array, one repeated parameter per value.
//                Only sorts web-kit can compute, so never sort=reviews.
//     url        "/api/catalog/products" with query encoded by URLSearchParams in api.md's parameter order.
//     webKit     the call that produced expected: runCatalogQuery(scope ? productsUnder(scope) : products, query),
//                with scope the path's slugs (null: the whole catalog) and query web-kit's CatalogQuery (q trimmed,
//                types, min and max in dollars, deals a boolean; web-kit's PAGE_SIZE is 12).
//     expected   the response body with items reduced to their ids, in order. facets.types counts result.base by each
//                product's path[2], its subcategory; products without one aren't counted, so every count is non-zero.
//   popular      { name, url, query, expected: { ids } } for sort=reviews&pageSize=8: the home page's "Popular right
//                now", sorted as storefront's app/(shop)/page.tsx sorts it (a stable sort by reviews, descending, over
//                the catalog's order, then the first 8). web-kit has no function for it.
//   departments  { url, expected }: GET /api/catalog/departments' whole body, counted with productsUnder at all three
//                levels.
//   refine       5 or more cases { url, query, expected }: GET /api/catalog/search/refine's whole body for query.q,
//                searchCatalog(q) counted by department in taxonomy order, leaving out departments without a match.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SERVICE_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATIONS_DIR = join(SERVICE_DIR, "migrations");
const WEB_KIT_VERSION = "0.1.0";

/** Every product starts with 100 units, except four low-stock demo items (database.md). */
const DEFAULT_STOCK = 100;
const LOW_STOCK = new Map([
  [3, 3],
  [13, 2],
  [21, 4],
  [44, 5],
]);

/** What web-kit 0.1.0 holds. A mismatch means the wrong package was loaded. */
const EXPECTED = {
  departments: 12,
  featured: 6,
  categories: 49,
  subcategories: 10,
  products: 72,
  colours: 61,
  coloured: 26,
};

function fail(message) {
  console.error(`generate-seed: ${message}`);
  process.exit(1);
}

const webKitDir = process.env.WEB_KIT_DIR;
if (!webKitDir) fail("set WEB_KIT_DIR to an installed @dmitra088/nextshop-web-kit@0.1.0 (see the header of this file)");

const pkg = JSON.parse(await readFile(join(webKitDir, "package.json"), "utf8"));
if (pkg.name !== "@dmitra088/nextshop-web-kit" || pkg.version !== WEB_KIT_VERSION) {
  fail(`WEB_KIT_DIR holds ${pkg.name}@${pkg.version}, not @dmitra088/nextshop-web-kit@${WEB_KIT_VERSION}`);
}

const load = (file) => import(pathToFileURL(join(webKitDir, "dist", "commerce", file)).href);
const { departments } = await load("taxonomy.js");
const { products, productsUnder } = await load("catalog.js");
const { runCatalogQuery, searchCatalog, SORTS, PAGE_SIZE } = await load("catalog-query.js");

// --- Rows ---------------------------------------------------------------------------------------------------------

const departmentRows = departments.map((department, index) => ({
  id: index + 1,
  slug: department.slug,
  name: department.name,
  position: index,
  featured: department.featured === true,
}));

// Depth-first in taxonomy order: each category followed by its subcategories. Leaves are what products point at.
const categoryRows = [];
const leafIdByPath = new Map();
departments.forEach((department, departmentIndex) => {
  department.categories.forEach((category, categoryIndex) => {
    const categoryId = categoryRows.length + 1;
    categoryRows.push({
      id: categoryId,
      departmentId: departmentIndex + 1,
      parentId: null,
      slug: category.slug,
      name: category.name,
      position: categoryIndex,
    });
    const subcategories = category.subcategories ?? [];
    if (subcategories.length === 0) leafIdByPath.set(`${department.slug}/${category.slug}`, categoryId);
    subcategories.forEach((subcategory, subcategoryIndex) => {
      const subcategoryId = categoryRows.length + 1;
      categoryRows.push({
        id: subcategoryId,
        departmentId: departmentIndex + 1,
        parentId: categoryId,
        slug: subcategory.slug,
        name: subcategory.name,
        position: subcategoryIndex,
      });
      leafIdByPath.set(`${department.slug}/${category.slug}/${subcategory.slug}`, subcategoryId);
    });
  });
});

const cents = (dollars) => Math.round(dollars * 100);

const productRows = products.map((product, index) => {
  const id = Number(product.id);
  if (id !== index + 1) fail(`product ${product.id} is at position ${index + 1}; ids must follow catalog order`);
  const path = product.path.join("/");
  const categoryId = leafIdByPath.get(path);
  if (categoryId === undefined) fail(`product ${id} (${product.name}) has path ${path}, which isn't a taxonomy leaf`);
  return {
    id,
    name: product.name,
    brand: product.brand,
    priceCents: cents(product.price),
    compareAtCents: product.compareAt ? cents(product.compareAt) : null,
    rating: product.rating.toFixed(1),
    reviewCount: product.reviews,
    categoryId,
    stock: LOW_STOCK.get(id) ?? DEFAULT_STOCK,
  };
});

const colourRows = products.flatMap((product) =>
  (product.colours ?? []).map((colour, position) => ({
    productId: Number(product.id),
    position,
    name: colour.name,
    hex: colour.hex.toLowerCase(),
  }))
);

const counts = {
  departments: departmentRows.length,
  featured: departmentRows.filter((row) => row.featured).length,
  categories: categoryRows.filter((row) => row.parentId === null).length,
  subcategories: categoryRows.filter((row) => row.parentId !== null).length,
  products: productRows.length,
  colours: colourRows.length,
  coloured: new Set(colourRows.map((row) => row.productId)).size,
};
for (const [key, expected] of Object.entries(EXPECTED)) {
  if (counts[key] !== expected) fail(`expected ${expected} ${key}, found ${counts[key]}`);
}

// --- SQL ----------------------------------------------------------------------------------------------------------

const literal = (value) => {
  if (value === null) return "NULL";
  if (typeof value === "boolean" || typeof value === "number") return String(value);
  return `'${String(value).replaceAll("'", "''")}'`;
};
/** A numeric(2,1) value such as "4.4", written unquoted. */
const raw = (value) => ({ raw: value });
const render = (value) => (value !== null && typeof value === "object" ? value.raw : literal(value));

function insert(table, columns, rows, { overriding = false } = {}) {
  const head = `INSERT INTO "${table}" (${columns.map((column) => `"${column}"`).join(", ")})`;
  const values = rows.map((row) => `  (${row.map(render).join(", ")})`).join(",\n");
  return `${head}${overriding ? " OVERRIDING SYSTEM VALUE" : ""} VALUES\n${values};`;
}

const setval = (table) =>
  `SELECT setval(pg_get_serial_sequence('${table}', 'id'), (SELECT max("id") FROM "${table}"));`;

const statements = [
  `-- Generated once by scripts/generate-seed.mjs from @dmitra088/nextshop-web-kit ${WEB_KIT_VERSION}\n` +
    "-- (commerce/taxonomy.js, commerce/catalog.js). Don't edit after merge; write a new migration instead.\n" +
    insert(
      "departments",
      ["id", "slug", "name", "position", "featured"],
      departmentRows.map((row) => [row.id, row.slug, row.name, row.position, row.featured]),
      { overriding: true }
    ),
  insert(
    "categories",
    ["id", "department_id", "parent_id", "slug", "name", "position"],
    categoryRows.map((row) => [row.id, row.departmentId, row.parentId, row.slug, row.name, row.position]),
    { overriding: true }
  ),
  insert(
    "products",
    [
      "id",
      "name",
      "brand",
      "price_cents",
      "compare_at_cents",
      "rating",
      "review_count",
      "category_id",
      "stock",
      "status",
    ],
    productRows.map((row) => [
      row.id,
      row.name,
      row.brand,
      row.priceCents,
      row.compareAtCents,
      raw(row.rating),
      row.reviewCount,
      row.categoryId,
      row.stock,
      "active",
    ]),
    { overriding: true }
  ),
  insert(
    "product_colours",
    ["product_id", "position", "name", "hex"],
    colourRows.map((row) => [row.productId, row.position, row.name, row.hex])
  ),
  // Move each identity sequence past the fixed ids, so the first admin-created product gets id 73.
  setval("departments"),
  setval("categories"),
  setval("products"),
];

// --- Write into the custom migration drizzle-kit created ----------------------------------------------------------

const journal = JSON.parse(await readFile(join(MIGRATIONS_DIR, "meta", "_journal.json"), "utf8"));
const seeds = journal.entries.filter((candidate) => candidate.tag.endsWith("_seed-catalog"));
if (seeds.length === 0) {
  fail("no *_seed-catalog migration in the journal: run drizzle-kit generate --custom --name=seed-catalog first");
}
if (seeds.length > 1) {
  fail(
    `the journal has ${seeds.length} seed migrations (${seeds.map((seed) => seed.tag).join(", ")}): remove the newer ` +
      "one (its .sql file, its meta snapshot and its journal entry). The seed exists, so skip drizzle-kit " +
      "generate --custom"
  );
}
const [entry] = seeds;

/** What drizzle-kit generate --custom puts in a new migration. */
const PLACEHOLDER = "-- Custom SQL migration file, put your code below! --";
const file = join(MIGRATIONS_DIR, `${entry.tag}.sql`);
const output = `${statements.join("\n--> statement-breakpoint\n")}\n`;
const current = await readFile(file, "utf8");
const summary =
  `${counts.departments} departments, ${counts.categories + counts.subcategories} categories, ` +
  `${counts.products} products, ${counts.colours} colours`;

if (current === output) {
  console.log(`generate-seed: migrations/${entry.tag}.sql is already up to date (${summary})`);
} else if (current.trim() === PLACEHOLDER || current.trim() === "") {
  await writeFile(file, output);
  console.log(`generate-seed: wrote migrations/${entry.tag}.sql: ${summary}`);
} else {
  fail(
    `migrations/${entry.tag}.sql already holds a different seed. A merged migration never changes: change seeded ` +
      "data with a new migration"
  );
}

// --- Parity fixture -----------------------------------------------------------------------------------------------

/**
 * GET /api/catalog/products cases as [name, query], the query in api.md's parameters and units (see the header). Each
 * uses a sort web-kit computes and its page size, so web-kit 0.1.0 itself gives every expected result.
 */
const LISTINGS = [
  // Every sort without q, over the whole catalog.
  ["defaults: relevance without q is id order", {}],
  ["sort=relevance and pageSize=12 sent explicitly, page 2", { sort: "relevance", page: "2", pageSize: "12" }],
  ["price-asc: equal prices keep id order", { sort: "price-asc" }],
  ["price-asc, page 2: four products at $29", { sort: "price-asc", page: "2" }],
  ["price-desc", { sort: "price-desc" }],
  ["rating: by rating, then review count", { sort: "rating" }],
  ["rating, page 2: products 25 and 68 tie on rating and review count", { sort: "rating", page: "2" }],
  ["newest: id descending", { sort: "newest" }],
  ["a page far past the end answers the last page", { sort: "price-desc", page: "99" }],
  ["deals=0 filters nothing", { deals: "0" }],
  // Every sort with q, and how its terms match.
  ["q=headphone: names containing the whole q come first (api.md's worked example)", { q: "headphone" }],
  ["q=headphones matches as headphone; no name contains headphones, so id order", { q: "headphones" }],
  ["q=headphone, price-asc", { q: "headphone", sort: "price-asc" }],
  ["q=headphone, price-desc", { q: "headphone", sort: "price-desc" }],
  ["q=headphone, rating", { q: "headphone", sort: "rating" }],
  ["q=headphone, newest", { q: "headphone", sort: "newest" }],
  ["q is lower-cased", { q: "HEADPHONE" }],
  ["q is trimmed before relevance compares it with names", { q: "  headphone  " }],
  ["multi-term q: relevance compares the whole q with the name", { q: "studio headphone" }],
  ["multi-term q matching a name and a subcategory", { q: "wireless headphones" }],
  ["multi-term q matching a brand and a category, price-desc", { q: "harlow audio", sort: "price-desc" }],
  ["q matches inside words: Kit, Kitebox, Kitchen", { q: "kit" }],
  ["q=audio, page 2", { q: "audio", page: "2" }],
  ["q with an apostrophe", { q: "children's" }],
  ["q=s strips to the empty term, which matches everything", { q: "s" }],
  ["q=s, the last page", { q: "s", page: "6" }],
  ["q=_ is an ordinary character, and no product has one", { q: "_" }],
  ["q=% is an ordinary character, and no product has one", { q: "%" }],
  ["a q that matches nothing", { q: "xylophone" }],
  ["a q that matches nothing, page 3: page 1 of 1", { q: "xylophone", page: "3" }],
  // path at all three depths.
  ["path: a department", { path: "electronics", pageSize: "12" }],
  ["path: a department, one page past the end", { path: "electronics", page: "4" }],
  ["path: a category", { path: "electronics/audio" }],
  ["path: a category, price-asc", { path: "electronics/audio", sort: "price-asc" }],
  ["path: a subcategory", { path: "electronics/audio/headphones" }],
  ["path: a subcategory, rating", { path: "electronics/audio/headphones", sort: "rating" }],
  ["path: a category without subcategories", { path: "home/kitchen" }],
  ["path: apparel/accessories, whose slug is also a subcategory's", { path: "apparel/accessories" }],
  ["path: an unknown category matches nothing", { path: "electronics/nothing" }],
  // type, one repeated parameter per value.
  ["type: one value, over the whole catalog", { type: ["headphones"] }],
  ["type: two values within a category", { path: "electronics/audio", type: ["headphones", "speakers"] }],
  ["type: three values, price-desc", { type: ["laptops", "monitors", "smartphones"], sort: "price-desc" }],
  ["type matches subcategories only: accessories leaves out apparel/accessories", { type: ["accessories"] }],
  ["type: a category's slug isn't a type", { path: "home", type: ["kitchen"] }],
  [
    "type: an unknown value matches nothing, but facets still count the base",
    { path: "electronics", type: ["no-such-type"] },
  ],
  ["type with q: facets.types ignores type", { q: "headphone", type: ["amplifiers"] }],
  // min and max in cents, rating, deals.
  ["min=1999: $19.99 leaves out $19", { min: "1999" }],
  ["max=1999: $19.99 keeps $19", { max: "1999" }],
  ["min and max between whole dollars, price-asc", { min: "1901", max: "2401", sort: "price-asc" }],
  ["min equal to max: both bounds are inclusive", { min: "1900", max: "1900" }],
  ["min above max matches nothing", { min: "50000", max: "10000" }],
  ["rating=4.5", { rating: "4.5" }],
  ["a fractional rating within a category", { path: "electronics/audio", rating: "4.45" }],
  ["rating=4.8, sorted by rating", { rating: "4.8", sort: "rating" }],
  ["deals=1: on sale only", { deals: "1" }],
  ["deals=1 within a department, price-desc", { path: "electronics", deals: "1", sort: "price-desc" }],
  // Combinations.
  [
    "api.md's reference SQL: path, a multi-term q, min, rating and type",
    { q: "wireless headphones", path: "electronics/audio", type: ["headphones"], min: "5000", rating: "4" },
  ],
  [
    "q, two types, min and rating, sorted by rating",
    { q: "audio", type: ["headphones", "amplifiers"], min: "10000", rating: "4.5", sort: "rating" },
  ],
  [
    "path, q=s, max and deals, price-asc",
    { q: "s", path: "electronics", max: "30000", deals: "1", sort: "price-asc" },
  ],
  ["page 2 of a one-page result answers page 1", { q: "s", type: ["headphones", "speakers"], page: "2" }],
];

/** GET /api/catalog/search/refine cases: one department, several, a multi-term q, everything and nothing. */
const REFINE_QUERIES = [
  "headphone",
  "headphones",
  "studio headphone",
  "wireless",
  "kit",
  "lumen",
  "outdoor",
  "children's",
  "s",
  "_",
  "%",
  "xylophone",
];

/** The home page's "Popular right now". */
const POPULAR_QUERY = { sort: "reviews", pageSize: "8" };

if (PAGE_SIZE !== 12) fail(`web-kit's PAGE_SIZE is ${PAGE_SIZE}; the fixture expects 12, api.md's default pageSize`);

const isString = (value) => typeof value === "string";
const positiveInteger = (value) => /^[1-9]\d*$/.test(value);

/** api.md's listProductsQuery rules, narrowed to what web-kit can compute, in api.md's parameter order. */
const LIST_PARAMS = {
  q: (value) => value.trim().length <= 100,
  path: (value) => /^[a-z0-9-]{1,50}(\/[a-z0-9-]{1,50}){0,2}$/.test(value),
  type: (value) => value.length <= 20 && value.every((type) => type.length >= 1 && type.length <= 50),
  min: positiveInteger,
  max: positiveInteger,
  rating: (value) => Number(value) > 0,
  deals: (value) => value === "0" || value === "1",
  sort: (value) => Object.hasOwn(SORTS, value),
  page: positiveInteger,
  pageSize: (value) => value === String(PAGE_SIZE),
};

/** The case's query in api.md's parameter order. Refuses anything the API would reject or web-kit can't compute. */
function listingQuery(name, query) {
  for (const [key, value] of Object.entries(query)) {
    const shaped = key === "type" ? Array.isArray(value) && value.every(isString) : isString(value);
    if (!Object.hasOwn(LIST_PARAMS, key) || !shaped || !LIST_PARAMS[key](value)) {
      fail(`listing "${name}": ${key}=${JSON.stringify(value)} isn't a query the API takes and web-kit can compute`);
    }
  }
  return Object.fromEntries(Object.keys(LIST_PARAMS).filter((key) => key in query).map((key) => [key, query[key]]));
}

/** The API query as web-kit's CatalogQuery: q trimmed (as the API and parseCatalogQuery both do), cents to dollars. */
function toCatalogQuery(query) {
  const catalogQuery = { q: (query.q ?? "").trim(), types: query.type ?? [] };
  if (query.min !== undefined) catalogQuery.min = Number(query.min) / 100;
  if (query.max !== undefined) catalogQuery.max = Number(query.max) / 100;
  if (query.rating !== undefined) catalogQuery.rating = Number(query.rating);
  catalogQuery.deals = query.deals === "1";
  catalogQuery.sort = query.sort ?? "relevance";
  catalogQuery.page = Number(query.page ?? 1);
  return catalogQuery;
}

/** The request's path and query string, each value of an array (type) sent as its own parameter. */
function toUrl(path, query) {
  const search = new URLSearchParams(
    Object.entries(query).flatMap(([key, value]) => [value].flat().map((item) => [key, item]))
  ).toString();
  return search ? `${path}?${search}` : path;
}

/** facets.types: the base set counted by subcategory slug (path[2]). Products without a subcategory aren't counted. */
function typeCounts(base) {
  const counts = new Map();
  for (const { path } of base) if (path[2] !== undefined) counts.set(path[2], (counts.get(path[2]) ?? 0) + 1);
  return Object.fromEntries(counts);
}

const listings = LISTINGS.map(([name, definition]) => {
  const query = listingQuery(name, definition);
  const scope = query.path ? query.path.split("/") : null;
  const catalogQuery = toCatalogQuery(query);
  const result = runCatalogQuery(scope ? productsUnder(scope) : products, catalogQuery);
  return {
    name,
    url: toUrl("/api/catalog/products", query),
    query,
    webKit: { scope, query: catalogQuery },
    expected: {
      ids: result.items.map((product) => product.id),
      total: result.total,
      page: result.page,
      pageCount: result.pageCount,
      facets: { types: typeCounts(result.base) },
    },
  };
});

const popular = {
  name: "the home page's Popular right now: the 8 most-reviewed products",
  url: toUrl("/api/catalog/products", POPULAR_QUERY),
  query: POPULAR_QUERY,
  // storefront's app/(shop)/page.tsx as it is: a stable sort, so equal review counts keep the catalog's (id) order.
  expected: { ids: [...products].sort((a, b) => b.reviews - a.reviews).slice(0, 8).map((product) => product.id) },
};

const countUnder = (...slugs) => productsUnder(slugs).length;
const departmentsBody = {
  departments: departments.map((department) => ({
    slug: department.slug,
    name: department.name,
    featured: department.featured === true,
    count: countUnder(department.slug),
    categories: department.categories.map((category) => ({
      slug: category.slug,
      name: category.name,
      count: countUnder(department.slug, category.slug),
      subcategories: (category.subcategories ?? []).map((subcategory) => ({
        slug: subcategory.slug,
        name: subcategory.name,
        count: countUnder(department.slug, category.slug, subcategory.slug),
      })),
    })),
  })),
};

const refine = REFINE_QUERIES.map((q) => {
  const length = q.trim().length;
  if (length < 1 || length > 100) fail(`refine q=${JSON.stringify(q)}: the API takes 1 to 100 characters`);
  const matches = searchCatalog(q);
  const count = (slug) => matches.filter((product) => product.path[0] === slug).length;
  return {
    url: toUrl("/api/catalog/search/refine", { q }),
    query: { q },
    expected: {
      departments: departments
        .map(({ slug, name }) => ({ slug, name, count: count(slug) }))
        .filter((department) => department.count > 0),
    },
  };
});

const urls = listings.map((listing) => listing.url);
const repeated = urls.filter((url, index) => urls.indexOf(url) !== index);
if (repeated.length > 0) fail(`listing cases repeat ${repeated.join(", ")}`);
if (listings.length < 40) fail(`${listings.length} listing cases; test/parity.test.ts needs at least 40`);
if (refine.length < 5) fail(`${refine.length} refine cases; test/parity.test.ts needs at least 5`);

const fixture = {
  generatedBy: `scripts/generate-seed.mjs, from ${pkg.name} ${WEB_KIT_VERSION}. The layout is in its header.`,
  listings,
  popular,
  departments: { url: "/api/catalog/departments", expected: departmentsBody },
  refine,
};

/** JSON with two-space indents that keeps an array or object on one line while the line fits in 120 columns. */
function toJson(value, indent = "", column = 0) {
  const flat = flatJson(value);
  if (value === null || typeof value !== "object" || column + flat.length + 1 <= 120) return flat;
  const inner = `${indent}  `;
  const lines = Array.isArray(value)
    ? value.map((item) => `${inner}${toJson(item, inner, inner.length)}`)
    : Object.entries(value).map(([key, item]) => {
        const head = `${inner}${JSON.stringify(key)}: `;
        return `${head}${toJson(item, inner, head.length)}`;
      });
  const [open, close] = Array.isArray(value) ? ["[", "]"] : ["{", "}"];
  return `${open}\n${lines.join(",\n")}\n${indent}${close}`;
}

function flatJson(value) {
  if (Array.isArray(value)) return `[${value.map(flatJson).join(", ")}]`;
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  const entries = Object.entries(value).map(([key, item]) => `${JSON.stringify(key)}: ${flatJson(item)}`);
  return entries.length > 0 ? `{ ${entries.join(", ")} }` : "{}";
}

const FIXTURE = "test/fixtures/catalog-parity.json";
const fixtureFile = join(SERVICE_DIR, FIXTURE);
const json = `${toJson(fixture)}\n`;
if (JSON.stringify(JSON.parse(json)) !== JSON.stringify(fixture)) fail(`${FIXTURE} doesn't round-trip as JSON`);
const fixtureSummary = `${listings.length} listings, the popular list, departments, ${refine.length} refine queries`;

await mkdir(dirname(fixtureFile), { recursive: true });
if ((await readFile(fixtureFile, "utf8").catch(() => null)) === json) {
  console.log(`generate-seed: ${FIXTURE} is already up to date (${fixtureSummary})`);
} else {
  await writeFile(fixtureFile, json);
  console.log(`generate-seed: wrote ${FIXTURE}: ${fixtureSummary}`);
}
