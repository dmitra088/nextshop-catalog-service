#!/usr/bin/env node
// Writes migrations/<NNNN>_seed-catalog.sql, the catalog seed, from the PUBLISHED @dmitra088/nextshop-web-kit 0.1.0
// (commerce/taxonomy.js and commerce/catalog.js), as docs/backend/database.md ("The catalog seed migration") specifies.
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
// nothing regenerates it; seeded data changes through new migrations. The output is deterministic, so a later run (to
// add the parity fixture, say) leaves an identical seed file alone. It refuses to overwrite a seed that differs, or to
// run while the journal has more than one *_seed-catalog entry.
import { readFile, writeFile } from "node:fs/promises";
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
const EXPECTED = { departments: 12, featured: 6, categories: 49, subcategories: 10, products: 72, colours: 61, coloured: 26 };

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
const { products } = await load("catalog.js");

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
    ["id", "name", "brand", "price_cents", "compare_at_cents", "rating", "review_count", "category_id", "stock", "status"],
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
      "one (its .sql file, its meta snapshot and its journal entry). The seed exists, so skip drizzle-kit generate --custom"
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
